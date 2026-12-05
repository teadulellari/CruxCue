import { execFileSync } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loadOrCreateSigningKey, loadSigningKey } from "./signing-key";

const temporaryRepositories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("repository signing key", () => {
  it("creates one durable private key across concurrent callers", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-key-"));
    temporaryRepositories.push(repository);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], {
      cwd: repository,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
    });

    const keys = await Promise.all(
      Array.from({ length: 12 }, () => loadOrCreateSigningKey(repository)),
    );
    expect(keys.every((key) => key.equals(keys[0]))).toBe(true);
    await expect(loadSigningKey(repository)).resolves.toEqual(keys[0]);

    const commonGitDirectory = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: repository, encoding: "utf8" },
    ).trim();
    const keyPath = join(commonGitDirectory, "cruxcue", "signing-key");
    if (process.platform !== "win32") expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
  });
});
