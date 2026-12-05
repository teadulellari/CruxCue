import {
  ActiveCheckSessionSchema,
  type ActiveCheckSession,
  type ChangeIdentity,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const ACTIVE_CHECK_RECORD_TYPE = "active-check";

export class ActiveCheckNotFoundError extends Error {
  constructor() {
    super("No active Understanding Check was found. Generate a question first.");
    this.name = "ActiveCheckNotFoundError";
  }
}

export function assertActiveCheckMatchesChange(
  session: ActiveCheckSession,
  identity: ChangeIdentity,
): void {
  if (
    session.identity.repositoryId !== identity.repositoryId ||
    session.identity.changeId !== identity.changeId
  ) {
    throw new Error(
      "The reviewed change no longer matches the active question. Refresh CruxCue and generate a new check for the current working changes.",
    );
  }
}

async function activeCheckPath(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/active-check.json",
    ],
    { cwd: workingDirectory },
  );
}

export async function saveActiveCheck(
  workingDirectory: string,
  session: ActiveCheckSession,
): Promise<void> {
  const validated = ActiveCheckSessionSchema.parse(session);
  const destination = await activeCheckPath(workingDirectory);
  await writeVersionedJson(destination, ACTIVE_CHECK_RECORD_TYPE, validated);
}

export async function loadActiveCheck(
  workingDirectory: string,
): Promise<ActiveCheckSession> {
  const source = await activeCheckPath(workingDirectory);
  try {
    return await readVersionedJson(
      source,
      ACTIVE_CHECK_RECORD_TYPE,
      ActiveCheckSessionSchema,
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") throw new ActiveCheckNotFoundError();
    throw new Error("The active Understanding Check record is invalid.", {
      cause: error,
    });
  }
}
