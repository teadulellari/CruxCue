import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { QuestionContextPackage } from "../domain/schemas";
import { loadRepositoryPolicy } from "../receipt/repository-policy";
import {
  checkRemoteProviderConsent,
  saveRemoteProviderConsent,
} from "./remote-consent";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("remote provider consent", () => {
  it("is repository/provider scoped and invalidates after privacy policy changes", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-consent-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const defaults = await loadRepositoryPolicy(repository);
    const context: QuestionContextPackage = {
      version: 1,
      changeId: `sha256:${"a".repeat(64)}`,
      risk: { level: "medium", reasons: ["Behavior changed."] },
      provider: "openrouter",
      model: "test-model",
      snippets: [
        {
          kind: "changed_symbol",
          file: "src/UserService.java",
          symbol: "UserService.getUser",
          lineStart: 1,
          lineEnd: 3,
          content: "class UserService {}",
          contentHash: `sha256:${"b".repeat(64)}`,
          redactions: [],
        },
      ],
      excludedFiles: [],
      approximateBytes: 1_000,
      coverage: { version: 1, complete: true, omissions: [] },
    };

    await expect(
      checkRemoteProviderConsent(repository, "openrouter", defaults, context),
    ).resolves.toEqual({ valid: false, reasons: ["missing_consent"] });
    await saveRemoteProviderConsent(
      repository,
      "openrouter",
      defaults,
      new Date("2026-08-20T12:00:00.000Z"),
      context,
    );
    await expect(
      checkRemoteProviderConsent(repository, "openrouter", defaults, context),
    ).resolves.toMatchObject({ valid: true, reasons: [] });
    await expect(
      checkRemoteProviderConsent(repository, "another-provider", defaults),
    ).resolves.toEqual({ valid: false, reasons: ["missing_consent"] });

    await writeFile(
      join(repository, ".cruxcue.yml"),
      'version: 1\nprivacy:\n  ignoredPaths: ["src/generated/**"]\n',
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);
    const changedPolicy = await loadRepositoryPolicy(repository);
    await expect(
      checkRemoteProviderConsent(repository, "openrouter", changedPolicy),
    ).resolves.toMatchObject({
      valid: false,
      reasons: ["privacy_policy_changed"],
    });
    await expect(
      checkRemoteProviderConsent(repository, "openrouter", defaults, {
        ...context,
        approximateBytes: 100_000,
        coverage: { version: 1, complete: true, omissions: [] },
      }),
    ).resolves.toMatchObject({ valid: true, reasons: [] });
    await expect(
      checkRemoteProviderConsent(repository, "openrouter", defaults, {
        ...context,
        snippets: context.snippets.map((snippet) => ({
          ...snippet,
          redactions: [
            {
              type: "assigned_secret" as const,
              count: 1,
            },
          ],
        })),
      }),
    ).resolves.toMatchObject({ valid: true, reasons: [] });
  });
});
