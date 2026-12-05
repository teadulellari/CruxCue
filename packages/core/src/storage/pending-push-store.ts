import {
  OutgoingPushSnapshotSchema,
  type OutgoingPushSnapshot,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const RECORD_TYPE = "pending-outgoing-push";

export class PendingPushNotFoundError extends Error {
  constructor() {
    super("No blocked outgoing push is available. Retry git push first.");
    this.name = "PendingPushNotFoundError";
  }
}

async function pendingPushPath(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/pending-push.json",
    ],
    { cwd: workingDirectory },
  );
}

export async function savePendingPush(
  workingDirectory: string,
  snapshot: OutgoingPushSnapshot,
): Promise<void> {
  await writeVersionedJson(
    await pendingPushPath(workingDirectory),
    RECORD_TYPE,
    OutgoingPushSnapshotSchema.parse(snapshot),
  );
}

export async function loadPendingPush(
  workingDirectory: string,
): Promise<OutgoingPushSnapshot> {
  try {
    return await readVersionedJson(
      await pendingPushPath(workingDirectory),
      RECORD_TYPE,
      OutgoingPushSnapshotSchema,
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") throw new PendingPushNotFoundError();
    throw error;
  }
}
