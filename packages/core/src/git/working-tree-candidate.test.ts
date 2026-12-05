import { execFileSync } from "node:child_process";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeStagedChanges } from "../analyzer/staged-analysis";
import { captureChangeIdentity } from "./change-identity";
import { listIndexedFiles, listStagedFiles, readIndexedFile } from "./staged-files";
import {
  commitSelectedWorkingTreeRegions,
  commitSelectedWorkingTreeChangeSet,
  inspectWorkingTreeChangeScope,
  listWorkingTreeChangeRegions,
  withSelectedWorkingTreeCandidateIndex,
  withSelectedWorkingTreeRegionCandidateIndex,
  withWorkingTreeCandidateIndex,
} from "./working-tree-candidate";

const repositories: string[] = [];

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim();
}

async function repositoryFixture(): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "cruxcue-candidate-"));
  repositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  git(repository, ["config", "user.name", "CruxCue Tests"]);
  git(repository, ["config", "user.email", "tests@cruxcue.invalid"]);
  await Promise.all([
    writeFile(join(repository, ".gitignore"), "ignored.tmp\n", "utf8"),
    writeFile(
      join(repository, "tracked.py"),
      "def value():\n    return 1\n",
      "utf8",
    ),
    writeFile(join(repository, "deleted.py"), "DELETED = False\n", "utf8"),
  ]);
  git(repository, ["add", "."]);
  git(repository, [
    "-c",
    "user.name=CruxCue",
    "-c",
    "user.email=dev@cruxcue.local",
    "commit",
    "-qm",
    "baseline",
  ]);
  return repository;
}

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("working-tree candidate index", () => {
  it("captures all unstaged changes without mutating the real index", async () => {
    const repository = await repositoryFixture();
    await Promise.all([
      writeFile(
        join(repository, "tracked.py"),
        "def value():\n    return 2\n",
        "utf8",
      ),
      writeFile(join(repository, "untracked.py"), "NEW_VALUE = 3\n", "utf8"),
      writeFile(join(repository, "ignored.tmp"), "secret\n", "utf8"),
      unlink(join(repository, "deleted.py")),
    ]);

    const candidate = await withWorkingTreeCandidateIndex(
      repository,
      async ({ environment }) => {
        const [identity, files, indexedFiles, analysis] = await Promise.all([
          captureChangeIdentity(repository, { environment }),
          listStagedFiles(repository, environment),
          listIndexedFiles(repository, environment),
          analyzeStagedChanges(repository, { environment }),
        ]);
        return { identity, files, indexedFiles, analysis };
      },
    );

    expect(candidate.files).toEqual([
      "deleted.py",
      "tracked.py",
      "untracked.py",
    ]);
    expect(candidate.analysis.changedFiles).toEqual(candidate.files);
    expect(candidate.indexedFiles).toContain("untracked.py");
    expect(candidate.indexedFiles).not.toContain("deleted.py");
    expect(candidate.indexedFiles).not.toContain("ignored.tmp");
    expect(git(repository, ["diff", "--cached", "--name-only"])).toBe("");
    expect(git(repository, ["status", "--short"])).toContain(" M tracked.py");

    git(repository, ["add", "-A"]);
    const stagedIdentity = await captureChangeIdentity(repository);
    expect(stagedIdentity.changeId).toBe(candidate.identity.changeId);
    expect(stagedIdentity.indexTreeOid).toBe(candidate.identity.indexTreeOid);
  });

  it("ignores staged files and preserves them while committing the verified unstaged set", async () => {
    const repository = await repositoryFixture();
    await writeFile(join(repository, "tracked.py"), "def value():\n    return 2\n", "utf8");
    git(repository, ["add", "tracked.py"]);
    await writeFile(join(repository, "deleted.py"), "DELETED = 'unstaged edit'\n", "utf8");

    const scope = await inspectWorkingTreeChangeScope(repository);
    expect(scope).toEqual({
      unstagedPaths: ["deleted.py"],
      stagedPaths: ["tracked.py"],
      overlappingPaths: [],
    });

    const candidate = await withWorkingTreeCandidateIndex(
      repository,
      async ({ environment }) => ({
        identity: await captureChangeIdentity(repository, { environment }),
        files: await listStagedFiles(repository, environment),
      }),
    );
    expect(candidate.files).toEqual(["deleted.py"]);

    await commitSelectedWorkingTreeChangeSet(
      repository,
      candidate.files,
      candidate.identity.changeId,
      "commit only unstaged changes",
    );

    expect(git(repository, ["show", "--format=", "--name-only", "HEAD"])).toBe(
      "deleted.py",
    );
    expect(git(repository, ["diff", "--cached", "--name-only"])).toBe(
      "tracked.py",
    );
    expect(git(repository, ["show", ":tracked.py"])).toContain("return 2");

    git(repository, ["reset", "-q", "HEAD", "--", "tracked.py"]);
    const afterUnstage = await inspectWorkingTreeChangeScope(repository);
    expect(afterUnstage.unstagedPaths).toEqual(["tracked.py"]);
    expect(afterUnstage.stagedPaths).toEqual([]);
  });

  it("blocks a file that has both staged and unstaged edits", async () => {
    const repository = await repositoryFixture();
    await writeFile(join(repository, "tracked.py"), "def value():\n    return 2\n", "utf8");
    git(repository, ["add", "tracked.py"]);
    await writeFile(join(repository, "tracked.py"), "def value():\n    return 3\n", "utf8");

    await expect(
      withWorkingTreeCandidateIndex(repository, async () => undefined),
    ).rejects.toThrow("both staged and unstaged edits: tracked.py");
  });

  it("changes identity when the reviewed working content drifts", async () => {
    const repository = await repositoryFixture();
    await writeFile(
      join(repository, "tracked.py"),
      "def value():\n    return 2\n",
      "utf8",
    );
    const first = await withWorkingTreeCandidateIndex(
      repository,
      async ({ environment }) =>
        await captureChangeIdentity(repository, { environment }),
    );
    await writeFile(
      join(repository, "tracked.py"),
      "def value():\n    return 3\n",
      "utf8",
    );
    const second = await withWorkingTreeCandidateIndex(
      repository,
      async ({ environment }) =>
        await captureChangeIdentity(repository, { environment }),
    );

    expect(second.changeId).not.toBe(first.changeId);
    expect(second.indexTreeOid).not.toBe(first.indexTreeOid);
  });

  it("binds a Change Set to selected paths without including unrelated edits", async () => {
    const repository = await repositoryFixture();
    await Promise.all([
      writeFile(join(repository, "tracked.py"), "def value():\n    return 2\n", "utf8"),
      writeFile(join(repository, "untracked.py"), "NEW_VALUE = 3\n", "utf8"),
    ]);
    const captureSelected = async () =>
      await withSelectedWorkingTreeCandidateIndex(
        repository,
        ["tracked.py"],
        async ({ environment }) => ({
          identity: await captureChangeIdentity(repository, { environment }),
          files: await listStagedFiles(repository, environment),
        }),
      );

    const first = await captureSelected();
    await writeFile(join(repository, "untracked.py"), "NEW_VALUE = 4\n", "utf8");
    const afterUnrelatedEdit = await captureSelected();
    await writeFile(join(repository, "tracked.py"), "def value():\n    return 5\n", "utf8");
    const afterSelectedEdit = await captureSelected();

    expect(first.files).toEqual(["tracked.py"]);
    expect(afterUnrelatedEdit.identity.changeId).toBe(first.identity.changeId);
    expect(afterSelectedEdit.identity.changeId).not.toBe(first.identity.changeId);
    expect(git(repository, ["diff", "--cached", "--name-only"])).toBe("");
  });

  it("commits exactly the verified Change Set through a private index", async () => {
    const repository = await repositoryFixture();
    await Promise.all([
      writeFile(join(repository, "tracked.py"), "def value():\n    return 2\n", "utf8"),
      writeFile(join(repository, "untracked.py"), "NEW_VALUE = 3\n", "utf8"),
    ]);
    const identity = await withSelectedWorkingTreeCandidateIndex(
      repository,
      ["tracked.py"],
      async ({ environment }) =>
        await captureChangeIdentity(repository, { environment }),
    );

    const commit = await commitSelectedWorkingTreeChangeSet(
      repository,
      ["tracked.py"],
      identity.changeId,
      "verified selected change",
    );

    expect(commit).toBe(git(repository, ["rev-parse", "HEAD"]));
    expect(git(repository, ["show", "--format=", "--name-only", "HEAD"])).toBe(
      "tracked.py",
    );
    expect(git(repository, ["status", "--short"])).toContain("?? untracked.py");
    expect(git(repository, ["diff", "--cached", "--name-only"])).toBe("");
  });

  it("captures and commits only selected hunks from one working file", async () => {
    const repository = await repositoryFixture();
    const baseline = Array.from({ length: 24 }, (_unused, index) => `LINE_${index + 1}`).join("\n") + "\n";
    await writeFile(join(repository, "multi.txt"), baseline, "utf8");
    git(repository, ["add", "multi.txt"]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "add multi-region fixture",
    ]);
    const changed = baseline.replace("LINE_2", "FIRST_SELECTED").replace("LINE_22", "SECOND_UNSELECTED");
    await writeFile(join(repository, "multi.txt"), changed, "utf8");
    const regions = await listWorkingTreeChangeRegions(repository, ["multi.txt"]);

    expect(regions).toHaveLength(2);
    const selected = [regions[0]!];
    const candidate = await withSelectedWorkingTreeRegionCandidateIndex(
      repository,
      selected,
      async ({ environment }) => ({
        identity: await captureChangeIdentity(repository, { environment }),
        content: await readIndexedFile(repository, "multi.txt", environment),
      }),
    );
    expect(candidate.content).toContain("FIRST_SELECTED");
    expect(candidate.content).toContain("LINE_22");
    expect(candidate.content).not.toContain("SECOND_UNSELECTED");

    await commitSelectedWorkingTreeRegions(
      repository,
      selected,
      candidate.identity.changeId,
      "commit selected hunk",
    );
    expect(git(repository, ["show", "HEAD:multi.txt"])).toContain("FIRST_SELECTED");
    expect(git(repository, ["show", "HEAD:multi.txt"])).toContain("LINE_22");
    expect(git(repository, ["diff", "--", "multi.txt"])).toContain(
      "SECOND_UNSELECTED",
    );
  });

  it("invalidates a selected hunk after its working content changes", async () => {
    const repository = await repositoryFixture();
    await writeFile(join(repository, "tracked.py"), "def value():\n    return 2\n", "utf8");
    const selected = await listWorkingTreeChangeRegions(repository, ["tracked.py"]);
    await writeFile(join(repository, "tracked.py"), "def value():\n    return 3\n", "utf8");

    await expect(
      withSelectedWorkingTreeRegionCandidateIndex(
        repository,
        selected,
        async () => undefined,
      ),
    ).rejects.toThrow("Selected Change Set region changed");
  });
});
