import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

import { GitCommandError, runGit, type GitEnvironment } from "./git-command";
import { captureChangeIdentity } from "./change-identity";

export interface WorkingTreeCandidateIndex {
  readonly repositoryRoot: string;
  readonly environment: GitEnvironment;
}

export interface WorkingTreeChangeScope {
  readonly unstagedPaths: readonly string[];
  readonly stagedPaths: readonly string[];
  readonly overlappingPaths: readonly string[];
}

function parseNullSeparatedPaths(output: string): readonly string[] {
  return output.split("\0").filter((path) => path.length > 0);
}

export async function inspectWorkingTreeChangeScope(
  workingDirectory: string,
): Promise<WorkingTreeChangeScope> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const [trackedUnstaged, untracked, staged] = await Promise.all([
    runGit(
      ["diff", "--name-only", "-z", "--diff-filter=ACDMRTUXB", "--", "."],
      { cwd: repositoryRoot, trimOutput: false },
    ),
    runGit(["ls-files", "--others", "--exclude-standard", "-z", "--", "."], {
      cwd: repositoryRoot,
      trimOutput: false,
    }),
    runGit(
      ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACDMRTUXB", "--", "."],
      { cwd: repositoryRoot, trimOutput: false },
    ),
  ]);
  const unstagedPaths = [
    ...new Set([
      ...parseNullSeparatedPaths(trackedUnstaged),
      ...parseNullSeparatedPaths(untracked),
    ]),
  ].sort();
  const stagedPaths = [...new Set(parseNullSeparatedPaths(staged))].sort();
  const stagedSet = new Set(stagedPaths);
  return {
    unstagedPaths,
    stagedPaths,
    overlappingPaths: unstagedPaths.filter((path) => stagedSet.has(path)),
  };
}

function assertNoStagedOverlap(
  scope: WorkingTreeChangeScope,
  selectedPaths: readonly string[] = scope.unstagedPaths,
): void {
  const selected = new Set(selectedPaths);
  const overlapping = scope.overlappingPaths.filter((path) => selected.has(path));
  if (overlapping.length > 0) {
    throw new Error(
      `CruxCue cannot review files with both staged and unstaged edits: ${overlapping.join(", ")}. Commit, unstage, or restore one side first.`,
    );
  }
}

function assertPathsAreUnstaged(
  scope: WorkingTreeChangeScope,
  selectedPaths: readonly string[],
): void {
  const unstaged = new Set(scope.unstagedPaths);
  const unavailable = selectedPaths.filter((path) => !unstaged.has(path));
  if (unavailable.length > 0) {
    throw new Error(
      `CruxCue only reviews unstaged changes. Unstage these files first: ${unavailable.join(", ")}.`,
    );
  }
  assertNoStagedOverlap(scope, selectedPaths);
}

export interface WorkingTreeChangeRegion {
  readonly id: `sha256:${string}`;
  readonly file: string;
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly preview: string;
  readonly patchHeader: string;
  readonly patchHunk: string;
  readonly wholeFile: boolean;
}

function regionId(file: string, patch: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(file).update("\0").update(patch).digest("hex")}`;
}

function hunkPreview(hunk: string): string {
  return (
    hunk
      .split("\n")
      .find((line) =>
        (line.startsWith("+") && !line.startsWith("+++")) ||
        (line.startsWith("-") && !line.startsWith("---")),
      )
      ?.slice(1)
      .trim()
      .slice(0, 120) || "Changed region"
  );
}

function parseFileRegions(file: string, patch: string): WorkingTreeChangeRegion[] {
  const hunkPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm;
  const matches = [...patch.matchAll(hunkPattern)];
  const wholeFile =
    matches.length === 0 ||
    /^(?:deleted file mode|similarity index|GIT binary patch|Binary files )/m.test(
      patch,
    );
  if (wholeFile) {
    return [
      {
        id: regionId(file, patch),
        file,
        oldStart: 1,
        oldLines: 0,
        newStart: 1,
        newLines: 0,
        preview: /deleted file mode/m.test(patch)
          ? "Delete file"
          : /binary/i.test(patch)
            ? "Binary or mode change"
            : "Entire file",
        patchHeader: patch,
        patchHunk: "",
        wholeFile: true,
      },
    ];
  }
  const firstHunk = matches[0];
  if (firstHunk?.index === undefined) return [];
  const header = patch.slice(0, firstHunk.index);
  return matches.map((match, index) => {
    const start = match.index!;
    const end = matches[index + 1]?.index ?? patch.length;
    const hunk = patch.slice(start, end);
    return {
      id: regionId(file, hunk),
      file,
      oldStart: Number(match[1]),
      oldLines: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newLines: match[4] === undefined ? 1 : Number(match[4]),
      preview: hunkPreview(hunk),
      patchHeader: header,
      patchHunk: hunk,
      wholeFile: false,
    };
  });
}

export async function listWorkingTreeChangeRegions(
  workingDirectory: string,
  selectedPaths: readonly string[],
): Promise<readonly WorkingTreeChangeRegion[]> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const paths = validateSelectedPaths(repositoryRoot, selectedPaths);
  const scope = await inspectWorkingTreeChangeScope(repositoryRoot);
  assertPathsAreUnstaged(scope, paths);
  return (
    await Promise.all(
      paths.map(async (file) => {
        const patch = await runGit(
          [
            "diff",
            "--binary",
            "--no-color",
            "--no-ext-diff",
            "--unified=3",
            "--",
            file,
          ],
          { cwd: repositoryRoot, trimOutput: false },
        );
        if (patch.length > 0) return parseFileRegions(file, patch);
        const workingBlob = await runGit(["hash-object", "--", file], {
          cwd: repositoryRoot,
        });
        return [
          {
            id: regionId(file, `whole-working-file:${workingBlob}`),
            file,
            oldStart: 1,
            oldLines: 0,
            newStart: 1,
            newLines: 0,
            preview: "Entire untracked file",
            patchHeader: "",
            patchHunk: "",
            wholeFile: true,
          } satisfies WorkingTreeChangeRegion,
        ];
      }),
    )
  ).flat();
}

async function assertSelectedRegionsCurrent(
  repositoryRoot: string,
  regions: readonly WorkingTreeChangeRegion[],
): Promise<void> {
  const current = await listWorkingTreeChangeRegions(
    repositoryRoot,
    regions.map((region) => region.file),
  );
  const currentIds = new Set(current.map((region) => region.id));
  const stale = regions.find((region) => !currentIds.has(region.id));
  if (stale !== undefined) {
    throw new Error(
      `Selected Change Set region changed: ${stale.file}:${stale.newStart}. Review the updated region selection.`,
    );
  }
}

function validateSelectedPaths(
  repositoryRoot: string,
  paths: readonly string[],
): readonly string[] {
  const unique = [...new Set(paths.map((path) => path.trim()))];
  if (unique.length === 0 || unique.some((path) => path.length === 0)) {
    throw new Error("A CruxCue Change Set requires at least one selected path.");
  }
  for (const path of unique) {
    const repositoryRelative = relative(repositoryRoot, join(repositoryRoot, path));
    if (
      isAbsolute(path) ||
      repositoryRelative === ".." ||
      repositoryRelative.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)
    ) {
      throw new Error(`Change Set path is outside the repository: ${path}`);
    }
  }
  return unique;
}

async function initializeCandidateIndexFromHead(
  repositoryRoot: string,
  environment: GitEnvironment,
): Promise<void> {
  try {
    await runGit(["read-tree", "HEAD"], {
      cwd: repositoryRoot,
      environment,
    });
  } catch (error) {
    if (!(error instanceof GitCommandError)) throw error;
    await runGit(["read-tree", "--empty"], {
      cwd: repositoryRoot,
      environment,
    });
  }
}

/**
 * Builds HEAD plus only unstaged working-tree changes in a private index.
 * Existing staged changes are ignored and the real index, working tree, and
 * repository object database are not modified.
 */
export async function withWorkingTreeCandidateIndex<T>(
  workingDirectory: string,
  operation: (candidate: WorkingTreeCandidateIndex) => Promise<T>,
): Promise<T> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const scope = await inspectWorkingTreeChangeScope(repositoryRoot);
  assertNoStagedOverlap(scope);
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cruxcue-working-candidate-"),
  );
  const temporaryIndex = join(temporaryDirectory, "index");
  const temporaryObjects = join(temporaryDirectory, "objects");

  try {
    const repositoryObjects = await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
      { cwd: repositoryRoot },
    );
    await mkdir(temporaryObjects, { recursive: true });
    const environment: GitEnvironment = {
      GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
      GIT_INDEX_FILE: temporaryIndex,
      GIT_OBJECT_DIRECTORY: temporaryObjects,
    };
    await initializeCandidateIndexFromHead(repositoryRoot, environment);
    if (scope.unstagedPaths.length > 0) {
      await runGit(["add", "-A", "--", ...scope.unstagedPaths], {
        cwd: repositoryRoot,
        environment,
      });
    }
    return await operation({ repositoryRoot, environment });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

/**
 * Builds an exact Change Set from HEAD plus only the selected working-tree
 * paths. Existing staging and unrelated working changes are intentionally not
 * part of the private index, so they cannot alter this snapshot identity.
 */
export async function withSelectedWorkingTreeCandidateIndex<T>(
  workingDirectory: string,
  selectedPaths: readonly string[],
  operation: (candidate: WorkingTreeCandidateIndex) => Promise<T>,
): Promise<T> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const paths = validateSelectedPaths(repositoryRoot, selectedPaths);
  const scope = await inspectWorkingTreeChangeScope(repositoryRoot);
  assertPathsAreUnstaged(scope, paths);
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cruxcue-selected-candidate-"),
  );
  const temporaryIndex = join(temporaryDirectory, "index");
  const temporaryObjects = join(temporaryDirectory, "objects");

  try {
    const repositoryObjects = await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
      { cwd: repositoryRoot },
    );
    await mkdir(temporaryObjects, { recursive: true });
    const environment: GitEnvironment = {
      GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
      GIT_INDEX_FILE: temporaryIndex,
      GIT_OBJECT_DIRECTORY: temporaryObjects,
    };
    try {
      await runGit(["read-tree", "HEAD"], { cwd: repositoryRoot, environment });
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      await runGit(["read-tree", "--empty"], {
        cwd: repositoryRoot,
        environment,
      });
    }
    await runGit(["add", "-A", "--", ...paths], {
      cwd: repositoryRoot,
      environment,
    });
    return await operation({ repositoryRoot, environment });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function applySelectedRegions(
  repositoryRoot: string,
  regions: readonly WorkingTreeChangeRegion[],
  environment: GitEnvironment,
): Promise<readonly string[]> {
  if (regions.length === 0) {
    throw new Error("A CruxCue Change Set requires at least one selected region.");
  }
  const paths = validateSelectedPaths(
    repositoryRoot,
    regions.map((region) => region.file),
  );
  for (const file of paths) {
    const selected = regions.filter((region) => region.file === file);
    if (selected.some((region) => region.wholeFile)) {
      await runGit(["add", "-A", "--", file], {
        cwd: repositoryRoot,
        environment,
      });
      continue;
    }
    const header = selected[0]?.patchHeader;
    if (header === undefined || selected.some((region) => region.patchHeader !== header)) {
      throw new Error(`Selected regions do not share one captured file patch: ${file}`);
    }
    await runGit(["apply", "--cached", "--whitespace=nowarn", "-"], {
      cwd: repositoryRoot,
      environment,
      input: `${header}${selected.map((region) => region.patchHunk).join("")}`,
    });
  }
  return paths;
}

export async function withSelectedWorkingTreeRegionCandidateIndex<T>(
  workingDirectory: string,
  selectedRegions: readonly WorkingTreeChangeRegion[],
  operation: (candidate: WorkingTreeCandidateIndex) => Promise<T>,
): Promise<T> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const paths = validateSelectedPaths(
    repositoryRoot,
    selectedRegions.map((region) => region.file),
  );
  const scope = await inspectWorkingTreeChangeScope(repositoryRoot);
  assertPathsAreUnstaged(scope, paths);
  await assertSelectedRegionsCurrent(repositoryRoot, selectedRegions);
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cruxcue-region-candidate-"),
  );
  const temporaryIndex = join(temporaryDirectory, "index");
  const temporaryObjects = join(temporaryDirectory, "objects");
  try {
    const repositoryObjects = await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
      { cwd: repositoryRoot },
    );
    await mkdir(temporaryObjects, { recursive: true });
    const environment: GitEnvironment = {
      GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
      GIT_INDEX_FILE: temporaryIndex,
      GIT_OBJECT_DIRECTORY: temporaryObjects,
    };
    try {
      await runGit(["read-tree", "HEAD"], { cwd: repositoryRoot, environment });
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      await runGit(["read-tree", "--empty"], { cwd: repositoryRoot, environment });
    }
    await applySelectedRegions(repositoryRoot, selectedRegions, environment);
    return await operation({ repositoryRoot, environment });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function commitSelectedWorkingTreeChangeSet(
  workingDirectory: string,
  selectedPaths: readonly string[],
  expectedChangeId: string,
  message: string,
): Promise<string> {
  if (message.trim().length === 0) throw new Error("Enter a commit message.");
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const paths = validateSelectedPaths(repositoryRoot, selectedPaths);
  const scope = await inspectWorkingTreeChangeScope(repositoryRoot);
  assertPathsAreUnstaged(scope, paths);
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cruxcue-selected-commit-"),
  );
  const temporaryIndex = join(temporaryDirectory, "index");
  const repositoryObjects = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    { cwd: repositoryRoot },
  );
  const environment: GitEnvironment = {
    GIT_INDEX_FILE: temporaryIndex,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
  };
  try {
    try {
      await runGit(["read-tree", "HEAD"], { cwd: repositoryRoot, environment });
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      await runGit(["read-tree", "--empty"], { cwd: repositoryRoot, environment });
    }
    await runGit(["add", "-A", "--", ...paths], {
      cwd: repositoryRoot,
      environment,
    });
    const identity = await captureChangeIdentity(repositoryRoot, { environment });
    if (identity.changeId !== expectedChangeId) {
      throw new Error(
        "The selected Change Set changed after verification. Refresh and complete the updated check before committing.",
      );
    }
    await runGit(["commit", "-m", message.trim()], {
      cwd: repositoryRoot,
      environment,
    });
    await runGit(["reset", "-q", "HEAD", "--", ...paths], {
      cwd: repositoryRoot,
    });
    return await runGit(["rev-parse", "HEAD"], { cwd: repositoryRoot });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function commitSelectedWorkingTreeRegions(
  workingDirectory: string,
  selectedRegions: readonly WorkingTreeChangeRegion[],
  expectedChangeId: string,
  message: string,
): Promise<string> {
  if (message.trim().length === 0) throw new Error("Enter a commit message.");
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const paths = validateSelectedPaths(
    repositoryRoot,
    selectedRegions.map((region) => region.file),
  );
  const scope = await inspectWorkingTreeChangeScope(repositoryRoot);
  assertPathsAreUnstaged(scope, paths);
  await assertSelectedRegionsCurrent(repositoryRoot, selectedRegions);
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "cruxcue-region-commit-"),
  );
  const temporaryIndex = join(temporaryDirectory, "index");
  const repositoryObjects = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-path", "objects"],
    { cwd: repositoryRoot },
  );
  const environment: GitEnvironment = {
    GIT_INDEX_FILE: temporaryIndex,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects,
  };
  try {
    try {
      await runGit(["read-tree", "HEAD"], { cwd: repositoryRoot, environment });
    } catch (error) {
      if (!(error instanceof GitCommandError)) throw error;
      await runGit(["read-tree", "--empty"], { cwd: repositoryRoot, environment });
    }
    await applySelectedRegions(
      repositoryRoot,
      selectedRegions,
      environment,
    );
    const identity = await captureChangeIdentity(repositoryRoot, { environment });
    if (identity.changeId !== expectedChangeId) {
      throw new Error(
        "The selected Change Set changed after verification. Refresh and complete the updated check before committing.",
      );
    }
    await runGit(["commit", "-m", message.trim()], {
      cwd: repositoryRoot,
      environment,
    });
    await runGit(["reset", "-q", "HEAD", "--", ...paths], {
      cwd: repositoryRoot,
    });
    return await runGit(["rev-parse", "HEAD"], { cwd: repositoryRoot });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
