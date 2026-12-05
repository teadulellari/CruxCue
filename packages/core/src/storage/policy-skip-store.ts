import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  PolicySkipEventSchema,
  type PolicySkipEvent,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const RECORD_TYPE = "policy-skip-event";

async function eventsDirectory(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/policy-skip-events",
    ],
    { cwd: workingDirectory },
  );
}

export async function savePolicySkipEvent(
  workingDirectory: string,
  event: PolicySkipEvent,
): Promise<void> {
  const directory = await eventsDirectory(workingDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeVersionedJson(
    join(directory, `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`),
    RECORD_TYPE,
    PolicySkipEventSchema.parse(event),
  );
}

export async function listPolicySkipEvents(
  workingDirectory: string,
): Promise<readonly PolicySkipEvent[]> {
  const directory = await eventsDirectory(workingDirectory);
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
        await readVersionedJson(
          join(directory, entry),
          RECORD_TYPE,
          PolicySkipEventSchema,
        ),
      ),
  );
}
