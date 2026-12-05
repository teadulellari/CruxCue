import { mkdir, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

import {
  PushBypassAuditEventSchema,
  PushBypassAuthorizationSchema,
  type PushBypassAuditEvent,
  type PushBypassAuthorization,
} from "../domain/schemas";
import {
  createPushBypassAuditEvent,
  verifyPushBypassSignature,
} from "../bypass/push-bypass";
import { runGit } from "../git/git-command";
import {
  readVersionedJson,
  withLocalStateLock,
  writeVersionedJson,
} from "./versioned-json-store";

const AUTHORIZATION_RECORD_TYPE = "push-bypass-authorization";
const EVENT_RECORD_TYPE = "push-bypass-audit-event";

export class PushBypassNotFoundError extends Error {
  constructor() {
    super("No active one-use push bypass was found.");
    this.name = "PushBypassNotFoundError";
  }
}

async function authorizationPath(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/push-bypass.json",
    ],
    { cwd: workingDirectory },
  );
}

async function eventsDirectory(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/push-bypass-events",
    ],
    { cwd: workingDirectory },
  );
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "";
}

async function loadAtPath(
  path: string,
  lock: boolean,
): Promise<PushBypassAuthorization> {
  try {
    return await readVersionedJson(
      path,
      AUTHORIZATION_RECORD_TYPE,
      PushBypassAuthorizationSchema,
      { lock },
    );
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new PushBypassNotFoundError();
    throw error;
  }
}

export async function loadPushBypassAuthorization(
  workingDirectory: string,
): Promise<PushBypassAuthorization> {
  return await loadAtPath(await authorizationPath(workingDirectory), true);
}

async function archiveWithoutLock(
  workingDirectory: string,
  source: string,
  expectedId: string,
  key: Uint8Array,
  options: {
    readonly outcome: "consumed" | "superseded";
    readonly occurredAt?: Date;
    readonly replacementAuthorizationId?: string;
  },
): Promise<PushBypassAuditEvent> {
  const claim = `${source}.claim-${expectedId}`;
  try {
    await rename(source, claim);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new PushBypassNotFoundError();
    throw error;
  }
  const authorization = await loadAtPath(claim, false);
  if (authorization.authorizationId !== expectedId) {
    await rename(claim, source);
    throw new Error("The active push bypass changed while being consumed.");
  }
  const event = createPushBypassAuditEvent(authorization, key, options);
  const directory = await eventsDirectory(workingDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeVersionedJson(
    join(directory, `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`),
    EVENT_RECORD_TYPE,
    event,
  );
  await unlink(claim);
  return event;
}

export async function consumePushBypassAuthorization(
  workingDirectory: string,
  expectedId: string,
  key: Uint8Array,
  occurredAt = new Date(),
): Promise<PushBypassAuditEvent> {
  const source = await authorizationPath(workingDirectory);
  return await withLocalStateLock(source, async () =>
    await archiveWithoutLock(workingDirectory, source, expectedId, key, {
      outcome: "consumed",
      occurredAt,
    }),
  );
}

export async function replacePushBypassAuthorization(
  workingDirectory: string,
  authorization: PushBypassAuthorization,
  key: Uint8Array,
  occurredAt = new Date(),
): Promise<PushBypassAuditEvent | undefined> {
  const destination = await authorizationPath(workingDirectory);
  return await withLocalStateLock(destination, async () => {
    let existing: PushBypassAuthorization | undefined;
    try {
      existing = await loadAtPath(destination, false);
    } catch (error) {
      if (!(error instanceof PushBypassNotFoundError)) throw error;
    }
    let event: PushBypassAuditEvent | undefined;
    if (existing !== undefined) {
      if (!verifyPushBypassSignature(existing, key)) {
        throw new Error(
          "The existing push bypass signature is invalid; refusing to replace it silently.",
        );
      }
      event = await archiveWithoutLock(
        workingDirectory,
        destination,
        existing.authorizationId,
        key,
        {
          outcome: "superseded",
          occurredAt,
          replacementAuthorizationId: authorization.authorizationId,
        },
      );
    }
    await writeVersionedJson(
      destination,
      AUTHORIZATION_RECORD_TYPE,
      PushBypassAuthorizationSchema.parse(authorization),
      { lock: false },
    );
    return event;
  });
}

export async function listPushBypassAuditEvents(
  workingDirectory: string,
): Promise<readonly PushBypassAuditEvent[]> {
  const directory = await eventsDirectory(workingDirectory);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  return await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .sort()
      .map(async (entry) =>
        await readVersionedJson(
          join(directory, entry),
          EVENT_RECORD_TYPE,
          PushBypassAuditEventSchema,
        ),
      ),
  );
}
