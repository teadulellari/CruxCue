import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { GitObjectIdSchema } from "../domain/schemas";
import { resolveRepositoryIdentity } from "./change-identity";
import { runGit } from "./git-command";

export interface PreparedCommitReverification {
  readonly commitOid: string;
  readonly firstParentOid: string;
  readonly worktreePath: string;
}

export async function prepareCommitReverification(
  workingDirectory: string,
  commit: string,
): Promise<PreparedCommitReverification> {
  const { repositoryRoot } = await resolveRepositoryIdentity(workingDirectory);
  const commitOid = GitObjectIdSchema.parse(
    await runGit(["rev-parse", "--verify", `${commit}^{commit}`], {
      cwd: repositoryRoot,
    }),
  );
  const parents = (
    await runGit(["rev-list", "--parents", "-n", "1", commitOid], {
      cwd: repositoryRoot,
    })
  )
    .split(/\s+/)
    .slice(1);
  const firstParentOid = parents[0];
  if (firstParentOid === undefined) {
    throw new Error(
      "Guided re-verification of a root commit is not supported; create an explicit exact push bypass or verify a successor commit.",
    );
  }
  const worktreePath = await mkdtemp(join(tmpdir(), "cruxcue-reverify-"));
  try {
    await runGit(
      ["worktree", "add", "--detach", worktreePath, firstParentOid],
      { cwd: repositoryRoot },
    );
    await runGit(["read-tree", "-m", "-u", "HEAD", `${commitOid}^{tree}`], {
      cwd: worktreePath,
    });
  } catch (error) {
    try {
      await runGit(["worktree", "remove", "--force", worktreePath], {
        cwd: repositoryRoot,
      });
    } catch {
      // Preserve the original preparation failure.
    }
    throw error;
  }
  return {
    commitOid,
    firstParentOid,
    worktreePath: await realpath(worktreePath),
  };
}

export async function removeCommitReverificationWorktree(
  workingDirectory: string,
  worktreePath: string,
): Promise<void> {
  const { repositoryRoot } = await resolveRepositoryIdentity(workingDirectory);
  const resolvedWorktreePath = await realpath(worktreePath);
  const porcelain = await runGit(["worktree", "list", "--porcelain", "-z"], {
    cwd: repositoryRoot,
    trimOutput: false,
  });
  const registeredPaths = porcelain
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  // Git emits forward slashes on Windows, while Node returns native paths.
  // Resolve both sides and use NUL records so quoting and spaces are preserved.
  const registered = await Promise.all(registeredPaths.map(async (path) => {
    try { return await realpath(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }));
  if (
    !registered.includes(resolvedWorktreePath) ||
    !basename(resolvedWorktreePath).startsWith("cruxcue-reverify-")
  ) {
    throw new Error("Refusing to remove a worktree that CruxCue did not prepare.");
  }
  await runGit(["worktree", "remove", "--force", resolvedWorktreePath], {
    cwd: repositoryRoot,
  });
}
