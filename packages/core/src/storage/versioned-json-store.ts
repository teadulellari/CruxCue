import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const STORAGE_VERSION = 1;
const DEFAULT_LOCK_TIMEOUT_MS = 2_000;
const DEFAULT_STALE_LOCK_MS = 30_000;

interface RuntimeSchema<T> {
  parse(value: unknown): T;
}

interface StorageEnvelope {
  readonly storageVersion: typeof STORAGE_VERSION;
  readonly recordType: string;
  readonly payload: unknown;
  readonly checksum: string;
}

export interface LocalStateLockOptions {
  readonly timeoutMs?: number;
  readonly staleAfterMs?: number;
}

export interface VersionedJsonOptions {
  readonly lock?: boolean;
  readonly migrateLegacy?: boolean;
}

export class LocalStateLockTimeoutError extends Error {
  constructor(readonly path: string) {
    super(`Timed out waiting for the CruxCue state lock at ${path}.`);
    this.name = "LocalStateLockTimeoutError";
  }
}

export class LocalStateCorruptionError extends Error {
  constructor(
    readonly path: string,
    readonly quarantinePath: string | undefined,
    options?: ErrorOptions,
  ) {
    super(
      quarantinePath === undefined
        ? `The CruxCue state at ${path} is corrupt.`
        : `The CruxCue state at ${path} was corrupt and moved to ${quarantinePath}.`,
      options,
    );
    this.name = "LocalStateCorruptionError";
  }
}

export type LocalStateFailureKind =
  | "corrupt"
  | "locked"
  | "permission"
  | "unknown";

export interface LocalStateFailureDiagnostic {
  readonly kind: LocalStateFailureKind;
  readonly message: string;
  readonly recovery: string;
}

function errorChain(error: unknown): readonly unknown[] {
  const chain: unknown[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    chain.push(current);
    seen.add(current);
    current =
      current instanceof Error && "cause" in current
        ? current.cause
        : undefined;
  }
  return chain;
}

/** Convert nested storage failures into accurate, actionable CLI diagnostics. */
export function diagnoseLocalStateFailure(
  error: unknown,
): LocalStateFailureDiagnostic {
  const chain = errorChain(error);
  const corrupt = chain.find(
    (candidate) => candidate instanceof LocalStateCorruptionError,
  );
  if (corrupt instanceof LocalStateCorruptionError) {
    return {
      kind: "corrupt",
      message: corrupt.message,
      recovery:
        corrupt.quarantinePath === undefined
          ? "The invalid record could not be quarantined. Check permissions, then move it aside and retry."
          : "The invalid record was quarantined. Retry the interrupted workflow to recreate current state.",
    };
  }

  const locked = chain.find(
    (candidate) => candidate instanceof LocalStateLockTimeoutError,
  );
  if (locked instanceof LocalStateLockTimeoutError) {
    return {
      kind: "locked",
      message: locked.message,
      recovery:
        "Wait for the other CruxCue process to finish. If no process is active, run doctor again after the stale-lock interval.",
    };
  }

  const permission = chain.find((candidate) =>
    ["EACCES", "EPERM", "EROFS"].includes(errorCode(candidate)),
  );
  if (permission instanceof Error) {
    const code = errorCode(permission);
    const path =
      "path" in permission && typeof permission.path === "string"
        ? ` at ${permission.path}`
        : "";
    return {
      kind: "permission",
      message: `CruxCue cannot access or lock repository-local state${path} (${code}).`,
      recovery:
        "Ensure the repository's Git metadata is writable by this user, then run doctor again. No record was quarantined.",
    };
  }

  return {
    kind: "unknown",
    message: error instanceof Error ? error.message : String(error),
    recovery:
      "Inspect the underlying error and repository-local state permissions, then retry. No quarantine is assumed.",
  };
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "";
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((entry) =>
      entry === undefined ? null : canonicalize(entry),
    );
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

function checksum(recordType: string, payload: unknown): string {
  const canonical = JSON.stringify(
    canonicalize({ storageVersion: STORAGE_VERSION, recordType, payload }),
  );
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

function envelope(recordType: string, payload: unknown): StorageEnvelope {
  return {
    storageVersion: STORAGE_VERSION,
    recordType,
    payload,
    checksum: checksum(recordType, payload),
  };
}

function parseEnvelope(value: unknown, recordType: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a JSON object.");
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.storageVersion !== STORAGE_VERSION) {
    throw new Error(`Unsupported storage version: ${String(candidate.storageVersion)}.`);
  }
  if (candidate.recordType !== recordType) {
    throw new Error(
      `Expected record type ${recordType}, received ${String(candidate.recordType)}.`,
    );
  }
  if (typeof candidate.checksum !== "string") {
    throw new Error("The storage checksum is missing.");
  }
  const expected = checksum(recordType, candidate.payload);
  if (candidate.checksum !== expected) {
    throw new Error("The storage checksum does not match the payload.");
  }
  return candidate.payload;
}

async function syncDirectory(path: string): Promise<void> {
  let directory;
  try {
    directory = await open(path, "r");
    await directory.sync();
  } catch (error) {
    // Windows can open a directory but rejects flushing that handle with EPERM.
    // File data was already synced before rename; keep all file/open failures
    // and POSIX permission failures fatal.
    const unsupportedWindowsDirectorySync =
      process.platform === "win32" && directory !== undefined && errorCode(error) === "EPERM";
    if (!unsupportedWindowsDirectorySync && !["EINVAL", "ENOTSUP", "EISDIR"].includes(errorCode(error))) {
      throw error;
    }
  } finally {
    await directory?.close();
  }
}

export async function writePrivateFileAtomically(
  destination: string,
  contents: string,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, destination);
    await chmod(destination, 0o600);
    await syncDirectory(dirname(destination));
  } catch (error) {
    await handle?.close();
    try {
      await unlink(temporary);
    } catch {
      // The temporary file may not have been created or may already be renamed.
    }
    throw error;
  }
}

async function removeStaleLock(
  lockPath: string,
  staleAfterMs: number,
): Promise<boolean> {
  try {
    const metadata = await stat(lockPath);
    if (Date.now() - metadata.mtimeMs <= staleAfterMs) return false;
    await unlink(lockPath);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return true;
    throw error;
  }
}

export async function withLocalStateLock<T>(
  targetPath: string,
  action: () => Promise<T>,
  options: LocalStateLockOptions = {},
): Promise<T> {
  const lockPath = `${targetPath}.lock`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_LOCK_MS;
  const deadline = Date.now() + timeoutMs;
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });

  let lock;
  while (lock === undefined) {
    let candidate;
    try {
      candidate = await open(lockPath, "wx", 0o600);
      await candidate.writeFile(
        `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`,
        "utf8",
      );
      await candidate.sync();
      lock = candidate;
    } catch (error) {
      await candidate?.close();
      if (candidate !== undefined) {
        try {
          await unlink(lockPath);
        } catch {
          // Preserve the original lock acquisition error.
        }
      }
      if (errorCode(error) !== "EEXIST") throw error;
      if (await removeStaleLock(lockPath, staleAfterMs)) continue;
      if (Date.now() >= deadline) {
        throw new LocalStateLockTimeoutError(lockPath);
      }
      await delay(Math.min(25, Math.max(1, deadline - Date.now())));
    }
  }

  try {
    return await action();
  } finally {
    await lock.close();
    try {
      await unlink(lockPath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
  }
}

async function quarantine(path: string): Promise<string | undefined> {
  const quarantinePath = `${path}.corrupt-${new Date()
    .toISOString()
    .replaceAll(":", "-")}-${randomUUID()}`;
  try {
    await rename(path, quarantinePath);
    await syncDirectory(dirname(path));
    return quarantinePath;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

export async function writeVersionedJson<T>(
  destination: string,
  recordType: string,
  payload: T,
  options: VersionedJsonOptions = {},
): Promise<void> {
  const write = async () => {
    await writePrivateFileAtomically(
      destination,
      `${JSON.stringify(envelope(recordType, payload), null, 2)}\n`,
    );
  };
  if (options.lock === false) return await write();
  await withLocalStateLock(destination, write);
}

export async function readVersionedJson<T>(
  source: string,
  recordType: string,
  schema: RuntimeSchema<T>,
  options: VersionedJsonOptions = {},
): Promise<T> {
  const read = async (): Promise<T> => {
    let parsed: unknown;
    let isEnvelope = false;
    let validated: T;
    try {
      parsed = JSON.parse(await readFile(source, "utf8"));
      isEnvelope =
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        "storageVersion" in parsed;
      const payload = isEnvelope ? parseEnvelope(parsed, recordType) : parsed;
      validated = schema.parse(payload);
    } catch (error) {
      if (errorCode(error) === "ENOENT") throw error;
      const quarantinePath = await quarantine(source);
      throw new LocalStateCorruptionError(source, quarantinePath, {
        cause: error,
      });
    }
    if (!isEnvelope && options.migrateLegacy !== false) {
      await writeVersionedJson(source, recordType, validated, { lock: false });
    }
    return validated;
  };
  if (options.lock === false) return await read();
  return await withLocalStateLock(source, read);
}
