import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  rename,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";

import {
  BypassAuditEventSchema,
  CommitBypassAuthorizationSchema,
  type BypassAuditEvent,
  type CommitBypassAuthorization,
} from "../domain/schemas";
import {
  createBypassAuditEvent,
  verifyCommitBypassSignature,
} from "../bypass/commit-bypass";
import { runGit } from "../git/git-command";
import {
  readVersionedJson,
  withLocalStateLock,
  writeVersionedJson,
} from "./versioned-json-store";

const BYPASS_AUTHORIZATION_RECORD_TYPE = "commit-bypass-authorization";
const BYPASS_AUDIT_EVENT_RECORD_TYPE = "bypass-audit-event";

export class CommitBypassNotFoundError extends Error {
  constructor() {
    super("No active one-use commit bypass was found.");
    this.name = "CommitBypassNotFoundError";
  }
}

async function activeBypassPath(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/commit-bypass.json",
    ],
    { cwd: workingDirectory },
  );
}

async function bypassEventsDirectory(
  workingDirectory: string,
): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/bypass-events",
    ],
    { cwd: workingDirectory },
  );
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "";
}

async function loadAuthorizationAtPath(
  source: string,
  lock: boolean,
): Promise<CommitBypassAuthorization> {
  try {
    return await readVersionedJson(
      source,
      BYPASS_AUTHORIZATION_RECORD_TYPE,
      CommitBypassAuthorizationSchema,
      { lock },
    );
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new CommitBypassNotFoundError();
    throw new Error("The active commit bypass record is invalid.", {
      cause: error,
    });
  }
}

export async function loadCommitBypassAuthorization(
  workingDirectory: string,
): Promise<CommitBypassAuthorization> {
  const source = await activeBypassPath(workingDirectory);
  return await loadAuthorizationAtPath(source, true);
}

export async function saveCommitBypassAuthorization(
  workingDirectory: string,
  authorization: CommitBypassAuthorization,
): Promise<void> {
  const destination = await activeBypassPath(workingDirectory);
  await writeVersionedJson(
    destination,
    BYPASS_AUTHORIZATION_RECORD_TYPE,
    CommitBypassAuthorizationSchema.parse(authorization),
  );
}

async function archiveActiveAuthorizationWithoutLock(
  workingDirectory: string,
  source: string,
  expectedAuthorizationId: string,
  signingKey: Uint8Array,
  options: {
    readonly outcome: "consumed" | "superseded";
    readonly occurredAt?: Date;
    readonly replacementAuthorizationId?: string;
  },
): Promise<BypassAuditEvent> {
  const eventsDirectory = await bypassEventsDirectory(workingDirectory);
  await mkdir(eventsDirectory, { recursive: true, mode: 0o700 });
  const claim = join(
    eventsDirectory,
    `.claim-${expectedAuthorizationId}-${randomUUID()}`,
  );
  try {
    await rename(source, claim);
  } catch (error) {
    if (errorCode(error) === "ENOENT") throw new CommitBypassNotFoundError();
    throw error;
  }

  const authorization = await readVersionedJson(
    claim,
    BYPASS_AUTHORIZATION_RECORD_TYPE,
    CommitBypassAuthorizationSchema,
    { lock: false },
  );
  if (authorization.authorizationId !== expectedAuthorizationId) {
    try {
      await rename(claim, source);
    } catch {
      // Preserve the claimed file rather than risk making it reusable twice.
    }
    throw new Error("The active bypass changed while it was being consumed.");
  }

  const event = createBypassAuditEvent(authorization, signingKey, options);
  const eventPath = join(
    eventsDirectory,
    `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`,
  );
  await writeVersionedJson(
    eventPath,
    BYPASS_AUDIT_EVENT_RECORD_TYPE,
    BypassAuditEventSchema.parse(event),
  );
  await unlink(claim);
  return event;
}

async function archiveActiveAuthorization(
  workingDirectory: string,
  expectedAuthorizationId: string,
  signingKey: Uint8Array,
  options: {
    readonly outcome: "consumed" | "superseded";
    readonly occurredAt?: Date;
    readonly replacementAuthorizationId?: string;
  },
): Promise<BypassAuditEvent> {
  const source = await activeBypassPath(workingDirectory);
  return await withLocalStateLock(source, async () =>
    archiveActiveAuthorizationWithoutLock(
      workingDirectory,
      source,
      expectedAuthorizationId,
      signingKey,
      options,
    ),
  );
}

export async function consumeCommitBypassAuthorization(
  workingDirectory: string,
  expectedAuthorizationId: string,
  signingKey: Uint8Array,
  occurredAt = new Date(),
): Promise<BypassAuditEvent> {
  return await archiveActiveAuthorization(
    workingDirectory,
    expectedAuthorizationId,
    signingKey,
    { outcome: "consumed", occurredAt },
  );
}

export async function replaceCommitBypassAuthorization(
  workingDirectory: string,
  authorization: CommitBypassAuthorization,
  signingKey: Uint8Array,
  occurredAt = new Date(),
): Promise<BypassAuditEvent | undefined> {
  const destination = await activeBypassPath(workingDirectory);
  return await withLocalStateLock(destination, async () => {
    let existing: CommitBypassAuthorization | undefined;
    try {
      existing = await loadAuthorizationAtPath(destination, false);
    } catch (error) {
      if (!(error instanceof CommitBypassNotFoundError)) throw error;
    }

    let event: BypassAuditEvent | undefined;
    if (existing !== undefined) {
      if (!verifyCommitBypassSignature(existing, signingKey)) {
        throw new Error(
          "The existing commit bypass signature is invalid; refusing to replace it silently.",
        );
      }
      event = await archiveActiveAuthorizationWithoutLock(
        workingDirectory,
        destination,
        existing.authorizationId,
        signingKey,
        {
          outcome: "superseded",
          occurredAt,
          replacementAuthorizationId: authorization.authorizationId,
        },
      );
    }
    await writeVersionedJson(
      destination,
      BYPASS_AUTHORIZATION_RECORD_TYPE,
      CommitBypassAuthorizationSchema.parse(authorization),
      { lock: false },
    );
    return event;
  });
}

export async function listBypassAuditEvents(
  workingDirectory: string,
): Promise<readonly BypassAuditEvent[]> {
  const directory = await bypassEventsDirectory(workingDirectory);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return [];
    throw error;
  }
  return await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .sort()
      .map(async (entry) =>
        readVersionedJson(
          join(directory, entry),
          BYPASS_AUDIT_EVENT_RECORD_TYPE,
          BypassAuditEventSchema,
        ),
      ),
  );
}
