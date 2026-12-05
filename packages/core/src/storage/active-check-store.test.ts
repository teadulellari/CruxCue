import { execFileSync } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { captureChangeIdentity } from "../git/change-identity";
import type { ActiveCheckSession } from "../domain/schemas";
import {
  assertActiveCheckMatchesChange,
  loadActiveCheck,
  saveActiveCheck,
} from "./active-check-store";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim();
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("active-check storage", () => {
  it("atomically saves a private repository-local record and detects stale changes", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-session-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    await writeFile(join(repository, "UserService.java"), "class UserService {}\n");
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
    await writeFile(
      join(repository, "UserService.java"),
      "class UserService { void getUser() {} }\n",
    );
    git(repository, ["add", "."]);
    const identity = await captureChangeIdentity(repository);
    const session: ActiveCheckSession = {
      version: 1,
      identity,
      context: {
        version: 1,
        changeId: identity.changeId,
        risk: { level: "medium", reasons: ["Java behavior changed."] },
        provider: "fake",
        model: "test-model",
        snippets: [
          {
            kind: "changed_symbol",
            file: "UserService.java",
            symbol: "UserService.getUser",
            lineStart: 1,
            lineEnd: 1,
            content: "void getUser() {}",
            contentHash: `sha256:${"b".repeat(64)}`,
            redactions: [],
          },
        ],
        excludedFiles: [],
        approximateBytes: 1,
        coverage: { version: 1, complete: true, omissions: [] },
      },
      question: {
        id: "question-1",
        type: "free_text",
        blocking: true,
        critical: false,
        knowledgeArea: "runtime_behavior",
        question: "What happens?",
        evidence: [
          {
            file: "UserService.java",
            symbol: "UserService.getUser",
            lineStart: 1,
            lineEnd: 1,
            contentHash: `sha256:${"b".repeat(64)}`,
          },
        ],
        requiredConcepts: ["behavior"],
      },
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: new Date().toISOString(),
      replacementCount: 1,
    };

    await saveActiveCheck(repository, session);
    await expect(loadActiveCheck(repository)).resolves.toEqual(session);
    const storedPath = git(repository, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/active-check.json",
    ]);
    if (process.platform !== "win32") expect((await stat(storedPath)).mode & 0o777).toBe(0o600);
    expect(() => assertActiveCheckMatchesChange(session, identity)).not.toThrow();

    await writeFile(
      join(repository, "UserService.java"),
      "class UserService { void changedAgain() {} }\n",
    );
    git(repository, ["add", "."]);
    const changedIdentity = await captureChangeIdentity(repository);
    expect(() =>
      assertActiveCheckMatchesChange(session, changedIdentity),
    ).toThrow("no longer matches");
  });
});
