import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  UnderstandingEvidenceSchema,
  type UnderstandingEvidence,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import {
  readVersionedJson,
  withLocalStateLock,
  writeVersionedJson,
} from "./versioned-json-store";

const RECORD_TYPE = "understanding-evidence";

async function evidenceDirectory(workingDirectory: string): Promise<string> {
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: workingDirectory },
  );
  return join(commonGitDirectory, "cruxcue", "understanding-evidence");
}

function recordName(evidence: UnderstandingEvidence): string {
  return `${evidence.questionSetId}.json`;
}

export async function saveUnderstandingEvidence(
  workingDirectory: string,
  evidence: UnderstandingEvidence,
): Promise<void> {
  const validated = UnderstandingEvidenceSchema.parse(evidence);
  const directory = await evidenceDirectory(workingDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const destination = join(directory, recordName(validated));
  await withLocalStateLock(destination, async () => {
    try {
      const existing = await readVersionedJson(
        destination,
        RECORD_TYPE,
        UnderstandingEvidenceSchema,
        { lock: false },
      );
      if (JSON.stringify(existing) === JSON.stringify(validated)) return;
      throw new Error(
        `Understanding evidence already exists for question set ${validated.questionSetId}.`,
      );
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      if (code !== "ENOENT") throw error;
    }
    await writeVersionedJson(destination, RECORD_TYPE, validated, {
      lock: false,
    });
  });
}

export async function listUnderstandingEvidence(
  workingDirectory: string,
): Promise<readonly UnderstandingEvidence[]> {
  const directory = await evidenceDirectory(workingDirectory);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return [];
    throw error;
  }
  const records = await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .map(
        async (entry) =>
          await readVersionedJson(
            join(directory, entry),
            RECORD_TYPE,
            UnderstandingEvidenceSchema,
          ),
      ),
  );
  return records.sort((left, right) =>
    right.completedAt.localeCompare(left.completedAt),
  );
}
