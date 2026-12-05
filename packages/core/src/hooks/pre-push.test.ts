import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  inspectPrePushHook,
  installPrePushHook,
  uninstallPrePushHook,
} from "./pre-push";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("installPrePushHook", () => {
  it.runIf(process.platform !== "win32")(
    "replays the exact protocol to the original hook and deterministic gate",
    async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-pre-push-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const hookPath = (await inspectPrePushHook(repository)).hookPath;
    await writeFile(
      hookPath,
      "#!/bin/sh\nprintf 'original:' >> \"$HOOK_LOG\"\ncat >> \"$HOOK_LOG\"\n",
      "utf8",
    );
    await chmod(hookPath, 0o755);
    const fakeCli = join(repository, "fake-cli.cjs");
    await writeFile(
      fakeCli,
      'const fs=require("node:fs");\n' +
        'const input=fs.readFileSync(0,"utf8");\n' +
        'fs.appendFileSync(process.env.HOOK_LOG,"cli:"+process.argv.slice(2).join(" ")+":"+input);\n' +
        'process.exit(Number(process.env.VERIFY_EXIT||"0"));\n',
      "utf8",
    );
    await installPrePushHook(repository, {
      nodePath: process.execPath,
      cliPath: fakeCli,
    });
    const protocol = `refs/heads/main ${"a".repeat(40)} refs/heads/main ${"b".repeat(40)}\n`;
    const log = join(repository, "hook.log");
    const result = spawnSync(hookPath, ["origin", "unused"], {
      cwd: repository,
      input: protocol,
      encoding: "utf8",
      env: { ...process.env, HOOK_LOG: log },
    });
    expect(result.status).toBe(0);
    expect(await readFile(log, "utf8")).toBe(
      `original:${protocol}cli:verify-push --remote origin:${protocol}`,
    );

    await writeFile(log, "", "utf8");
    const blocked = spawnSync(hookPath, ["origin", "unused"], {
      cwd: repository,
      input: protocol,
      encoding: "utf8",
      env: { ...process.env, HOOK_LOG: log, VERIFY_EXIT: "4" },
    });
    expect(blocked.status).toBe(4);
    expect(blocked.stderr).toContain("blocked this push");
    await expect(uninstallPrePushHook(repository)).resolves.toMatchObject({
      restoredBackup: true,
    });
    },
  );
});
