import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { captureChangeIdentity } from "./change-identity";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      LC_ALL: "C",
    },
  }).trim();
}

async function createRepository(): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "cruxcue-identity-"));
  temporaryRepositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  return repository;
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("captureChangeIdentity", () => {
  it("changes for staged content but ignores later unstaged edits", async () => {
    const repository = await createRepository();
    const sourcePath = join(repository, "UserService.java");

    await writeFile(sourcePath, "class UserService {}\n", "utf8");
    git(repository, ["add", "UserService.java"]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "baseline",
    ]);

    const indexBeforeCapture = await readFile(join(repository, ".git", "index"));
    const baseline = await captureChangeIdentity(repository);
    const indexAfterCapture = await readFile(join(repository, ".git", "index"));

    await writeFile(
      sourcePath,
      "class UserService { String getUser() { return \"Ada\"; } }\n",
      "utf8",
    );
    git(repository, ["add", "UserService.java"]);
    const staged = await captureChangeIdentity(repository);

    await writeFile(
      sourcePath,
      "class UserService { String getUser() { return \"Grace\"; } }\n",
      "utf8",
    );
    const withUnstagedEdit = await captureChangeIdentity(repository);

    expect(staged.changeId).not.toBe(baseline.changeId);
    expect(withUnstagedEdit.changeId).toBe(staged.changeId);
    expect(withUnstagedEdit.indexTreeOid).toBe(staged.indexTreeOid);
    expect(staged.baseCommitOid).toBe(baseline.baseCommitOid);
    expect(indexAfterCapture).toEqual(indexBeforeCapture);
  });

  it("uses the empty tree as the base on an unborn branch", async () => {
    const repository = await createRepository();

    const identity = await captureChangeIdentity(repository);
    const emptyTree = git(repository, ["hash-object", "-t", "tree", "--stdin"]);

    expect(identity.branch).toBe("main");
    expect(identity.baseCommitOid).toBe(emptyTree);
    expect(identity.indexTreeOid).toBe(emptyTree);
  });
});
