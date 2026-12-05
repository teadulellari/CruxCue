import { readdir, readFile, rm } from "node:fs/promises";
import { basename, join, relative } from "node:path";

import { captureChangeIdentity } from "../git/change-identity";
import { runGit } from "../git/git-command";

export interface LocalDataExportRecord {
  readonly scope: "worktree" | "repository";
  readonly path: string;
  readonly value: unknown;
}

export interface LocalDataExport {
  readonly version: 1;
  readonly exportedAt: string;
  readonly repositoryId: string;
  readonly records: readonly LocalDataExportRecord[];
}

async function localDataDirectories(workingDirectory: string): Promise<{
  readonly worktrees: readonly string[];
  readonly repository: string;
}> {
  const [worktreeList, commonGitDirectory] = await Promise.all([
    runGit(["worktree", "list", "--porcelain"], {
      cwd: workingDirectory,
      trimOutput: false,
    }),
    runGit(["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: workingDirectory,
    }),
  ]);
  const worktreeRoots = worktreeList
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  const worktrees = await Promise.all(
    worktreeRoots.map(async (root) =>
      await runGit(
        ["rev-parse", "--path-format=absolute", "--git-path", "cruxcue"],
        { cwd: root },
      ),
    ),
  );
  const repository = join(commonGitDirectory, "cruxcue");
  if (
    worktrees.some((worktree) => basename(worktree) !== "cruxcue") ||
    basename(repository) !== "cruxcue"
  ) {
    throw new Error("Refusing to access an unexpected local data directory.");
  }
  return { worktrees: [...new Set(worktrees)], repository };
}

async function readJsonRecords(
  root: string,
  scope: LocalDataExportRecord["scope"],
): Promise<LocalDataExportRecord[]> {
  const records: LocalDataExportRecord[] = [];
  const visit = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? String(error.code) : "";
      if (code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".json") &&
        !entry.name.endsWith(".lock")
      ) {
        const value = JSON.parse(await readFile(path, "utf8")) as unknown;
        records.push({
          scope,
          path: relative(root, path).split("\\").join("/"),
          value,
        });
      }
    }
  };
  await visit(root);
  return records;
}

export async function exportLocalData(
  workingDirectory: string,
  exportedAt = new Date(),
): Promise<LocalDataExport> {
  const [identity, directories] = await Promise.all([
    captureChangeIdentity(workingDirectory),
    localDataDirectories(workingDirectory),
  ]);
  const worktreeRecords = (
    await Promise.all(
      directories.worktrees.map(async (directory) =>
        await readJsonRecords(directory, "worktree"),
      ),
    )
  ).flat();
  const repositoryRecords =
    directories.worktrees.includes(directories.repository)
      ? []
      : await readJsonRecords(directories.repository, "repository");
  return {
    version: 1,
    exportedAt: exportedAt.toISOString(),
    repositoryId: identity.repositoryId,
    records: [...worktreeRecords, ...repositoryRecords],
  };
}

export async function deleteLocalData(
  workingDirectory: string,
): Promise<{ readonly deletedDirectories: readonly string[] }> {
  const directories = await localDataDirectories(workingDirectory);
  const targets = [
    ...new Set([...directories.worktrees, directories.repository]),
  ];
  for (const target of targets) {
    await rm(target, { recursive: true, force: true });
  }
  return { deletedDirectories: targets };
}
