import {
  BranchSynthesisSchema,
  type BranchSynthesis,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const RECORD_TYPE = "branch-synthesis";

export class BranchSynthesisNotFoundError extends Error {
  constructor() {
    super("No branch synthesis exists for the outgoing high-risk work.");
    this.name = "BranchSynthesisNotFoundError";
  }
}

async function synthesisPath(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/branch-synthesis.json",
    ],
    { cwd: workingDirectory },
  );
}

export async function saveBranchSynthesis(
  workingDirectory: string,
  synthesis: BranchSynthesis,
): Promise<void> {
  await writeVersionedJson(
    await synthesisPath(workingDirectory),
    RECORD_TYPE,
    BranchSynthesisSchema.parse(synthesis),
  );
}

export async function loadBranchSynthesis(
  workingDirectory: string,
): Promise<BranchSynthesis> {
  try {
    return await readVersionedJson(
      await synthesisPath(workingDirectory),
      RECORD_TYPE,
      BranchSynthesisSchema,
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") throw new BranchSynthesisNotFoundError();
    throw error;
  }
}
