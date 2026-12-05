import { dirname } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { runGit } from "./git-command";

/** Resolve the actual worktree, including nested repositories and worktrees. */
export async function resolveRepositoryRoot(directory: string): Promise<string> {
  return await realpath(await runGit(["rev-parse", "--show-toplevel"], { cwd: directory, isolateRepository: true }));
}

/** SCM selections must belong to exactly one repository; never discard outsiders. */
export async function resolveSelectedRepository(files: readonly string[]): Promise<string> {
  if (files.length === 0) throw new Error("Select files from one Git repository first.");
  const roots = await Promise.all(files.map(async (file) => {
    let directory = dirname(file);
    for (;;) {
      try { await stat(directory); break; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(directory) === directory) throw error;
        directory = dirname(directory);
      }
    }
    return await resolveRepositoryRoot(directory);
  }));
  if (new Set(roots).size !== 1) {
    throw new Error("The selection spans multiple repositories. Create one Change Set per repository.");
  }
  return roots[0]!;
}
