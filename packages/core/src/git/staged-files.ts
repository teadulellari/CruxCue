import { runGit, type GitEnvironment } from "./git-command";

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

function parseNullSeparated(output: string): string[] {
  return output.split("\0").filter((value) => value.length > 0);
}

export async function listStagedFiles(
  repositoryRoot: string,
  environment?: GitEnvironment,
): Promise<string[]> {
  const output = await runGit(
    [
      "diff",
      "--cached",
      "--name-only",
      "--no-renames",
      "-z",
      "--diff-filter=ACMRD",
    ],
    { cwd: repositoryRoot, environment, trimOutput: false },
  );

  return parseNullSeparated(output);
}

export async function listIndexedJavaTests(
  repositoryRoot: string,
  environment?: GitEnvironment,
): Promise<string[]> {
  const output = await runGit(["ls-files", "-z", "--", "*.java"], {
    cwd: repositoryRoot,
    environment,
    trimOutput: false,
  });

  return parseNullSeparated(output).filter(
    (file) =>
      (file.startsWith("src/test/") || file.includes("/src/test/")) &&
      (file.endsWith("Test.java") || file.endsWith("Tests.java")),
  );
}

export async function listIndexedJavaFiles(
  repositoryRoot: string,
  environment?: GitEnvironment,
): Promise<string[]> {
  const output = await runGit(["ls-files", "-z", "--", "*.java"], {
    cwd: repositoryRoot,
    environment,
    trimOutput: false,
  });
  return parseNullSeparated(output);
}

export async function listIndexedFiles(
  repositoryRoot: string,
  environment?: GitEnvironment,
): Promise<string[]> {
  const output = await runGit(["ls-files", "-z"], {
    cwd: repositoryRoot,
    environment,
    trimOutput: false,
  });
  return parseNullSeparated(output);
}

export async function readIndexedFile(
  repositoryRoot: string,
  file: string,
  environment?: GitEnvironment,
): Promise<string> {
  return await runGit(["show", `:${file}`], {
    cwd: repositoryRoot,
    environment,
    trimOutput: false,
  });
}

export async function readBaseFile(
  repositoryRoot: string,
  file: string,
  environment?: GitEnvironment,
): Promise<string> {
  try {
    return await runGit(["show", `HEAD:${file}`], {
      cwd: repositoryRoot,
      environment,
      trimOutput: false,
    });
  } catch {
    return "";
  }
}

export interface ChangedLineSides {
  readonly before: readonly LineRange[];
  readonly after: readonly LineRange[];
  readonly patch: string;
  readonly deletionAnchors: readonly LineRange[];
}

export async function changedLineSides(
  repositoryRoot: string,
  file: string,
  environment?: GitEnvironment,
): Promise<ChangedLineSides> {
  const patch = await runGit([
    "diff", "--cached", "--no-renames", "--unified=0", "--no-ext-diff", "--no-textconv", "--no-color", "--", file,
  ], { cwd: repositoryRoot, environment, trimOutput: false });
  const deletionAnchors: LineRange[] = [];
  const before: LineRange[] = [];
  const after: LineRange[] = [];
  const pattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  for (const match of patch.matchAll(pattern)) {
    const oldStart = Number(match[1]); const oldCount = Number(match[2] ?? 1);
    const newStart = Number(match[3]); const newCount = Number(match[4] ?? 1);
    if (oldCount > 0) before.push({ start: oldStart, end: oldStart + oldCount - 1 });
    if (newCount > 0) after.push({ start: newStart, end: newStart + newCount - 1 });
    else if (oldCount > 0) deletionAnchors.push({ start: Math.max(1, newStart), end: Math.max(1, newStart) });
  }
  return { before, after, patch, deletionAnchors };
}

export async function changedLineRanges(
  repositoryRoot: string, file: string, environment?: GitEnvironment,
): Promise<LineRange[]> {
  return [...(await changedLineSides(repositoryRoot, file, environment)).after];
}

export async function readTreeFile(
  repositoryRoot: string, revision: string, file: string, environment?: GitEnvironment,
): Promise<string> {
  return await runGit(["show", `${revision}:${file}`], { cwd: repositoryRoot, environment, trimOutput: false });
}
