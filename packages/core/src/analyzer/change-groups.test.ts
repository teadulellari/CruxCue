import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { suggestChangeSetGroups } from "./change-groups";
import { analyzeStagedChanges } from "./staged-analysis";

const repositories: string[] = [];

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map(async (repository) =>
      await rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("Change Set behavior grouping", () => {
  it("suggests independent application modules as actionable groups", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-groups-"));
    repositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    await Promise.all([
      mkdir(join(repository, "apps/api"), { recursive: true }),
      mkdir(join(repository, "apps/web"), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(repository, "apps/api/auth.py"), "def allow():\n    return False\n"),
      writeFile(join(repository, "apps/web/login.ts"), "export const label = 'old';\n"),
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
    await Promise.all([
      writeFile(join(repository, "apps/api/auth.py"), "def allow():\n    return True\n"),
      writeFile(join(repository, "apps/web/login.ts"), "export const label = 'new';\n"),
    ]);
    git(repository, ["add", "."]);

    const groups = suggestChangeSetGroups(await analyzeStagedChanges(repository));

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.title)).toEqual([
      "apps/api behavior",
      "apps/web behavior",
    ]);
  });
});
