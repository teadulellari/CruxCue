import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  inspectPreCommitHook,
  installPreCommitHook,
  resolvePreCommitHookPath,
  uninstallPreCommitHook,
} from "./pre-commit";

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim();
}

async function createRepository(prefix = "cruxcue-hook-"): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), prefix));
  temporaryRepositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  return repository;
}

async function createFakeCli(repository: string): Promise<string> {
  const cliPath = join(repository, "fake-cruxcue.cjs");
  await writeFile(
    cliPath,
    'const fs = require("node:fs");\n' +
      'fs.appendFileSync(process.env.HOOK_LOG, "verify\\n");\n' +
      'if (process.argv[2] !== "commit-gate") process.exit(9);\n' +
      'process.exit(Number(process.env.VERIFY_EXIT || "0"));\n',
    "utf8",
  );
  return cliPath;
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("installPreCommitHook", () => {
  it.runIf(process.platform !== "win32")(
    "preserves and runs an existing hook exactly once before blocking verification",
    async () => {
    const repository = await createRepository("cruxcue-hook-'quote-");
    const hookPath = await resolvePreCommitHookPath(repository);
    const original =
      "#!/bin/sh\n" +
      'echo original >> "$HOOK_LOG"\n' +
      'if [ "${ORIGINAL_FAIL:-0}" -ne 0 ]; then exit "$ORIGINAL_FAIL"; fi\n';
    await writeFile(hookPath, original, "utf8");
    await chmod(hookPath, 0o755);
    const cliPath = await createFakeCli(repository);
    const logPath = join(repository, "hook.log");

    const first = await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath,
    });
    expect(first).toMatchObject({
      hookPath,
      backupPath: `${hookPath}.cruxcue-original`,
      preservedExistingHook: true,
      alreadyManaged: false,
    });
    expect(await readFile(`${hookPath}.cruxcue-original`, "utf8")).toBe(
      original,
    );
    expect((await stat(hookPath)).mode & 0o777).toBe(0o755);

    const successful = spawnSync(hookPath, [], {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, HOOK_LOG: logPath },
    });
    expect(successful.status).toBe(0);
    expect(await readFile(logPath, "utf8")).toBe("original\nverify\n");

    const second = await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath,
    });
    expect(second.alreadyManaged).toBe(true);
    await writeFile(logPath, "", "utf8");
    const blocked = spawnSync(hookPath, [], {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, HOOK_LOG: logPath, VERIFY_EXIT: "3" },
    });
    expect(blocked.status).toBe(3);
    expect(blocked.stderr).toContain("CruxCue blocked this commit");
    expect(await readFile(logPath, "utf8")).toBe("original\nverify\n");

    await writeFile(logPath, "", "utf8");
    const originalBlocked = spawnSync(hookPath, [], {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, HOOK_LOG: logPath, ORIGINAL_FAIL: "7" },
    });
    expect(originalBlocked.status).toBe(7);
    expect(await readFile(logPath, "utf8")).toBe("original\n");
    },
  );

  it("installs into a configured hooks path without inventing a backup", async () => {
    const repository = await createRepository();
    git(repository, ["config", "core.hooksPath", ".custom-hooks"]);
    const cliPath = await createFakeCli(repository);
    const result = await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath,
    });

    expect(result.hookPath).toBe(
      join(await realpath(repository), ".custom-hooks", "pre-commit"),
    );
    expect(result.preservedExistingHook).toBe(false);
    expect(result.backupPath).toBeUndefined();
  });

  it("restores the original hook on uninstall and is idempotent without one", async () => {
    const repository = await createRepository();
    const hookPath = await resolvePreCommitHookPath(repository);
    const original = "#!/bin/sh\necho original\n";
    await writeFile(hookPath, original, "utf8");
    await chmod(hookPath, 0o755);
    const cliPath = await createFakeCli(repository);
    await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath,
    });
    await expect(inspectPreCommitHook(repository)).resolves.toMatchObject({
      state: "installed",
      managedHookExists: true,
      backupExists: true,
    });

    await expect(uninstallPreCommitHook(repository)).resolves.toMatchObject({
      restoredBackup: true,
      alreadyUninstalled: false,
    });
    expect(await readFile(hookPath, "utf8")).toBe(original);

    await rm(hookPath);
    await expect(uninstallPreCommitHook(repository)).resolves.toMatchObject({
      restoredBackup: false,
      alreadyUninstalled: true,
    });
  });

  it("repairs an interrupted install when only the preserved backup remains", async () => {
    const repository = await createRepository();
    const hookPath = await resolvePreCommitHookPath(repository);
    const backupPath = `${hookPath}.cruxcue-original`;
    const original = "#!/bin/sh\necho recovered\n";
    await writeFile(backupPath, original, "utf8");
    await chmod(backupPath, 0o755);
    await expect(inspectPreCommitHook(repository)).resolves.toMatchObject({
      state: "repairable",
    });

    const result = await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath: await createFakeCli(repository),
    });
    expect(result.preservedExistingHook).toBe(true);
    await expect(inspectPreCommitHook(repository)).resolves.toMatchObject({
      state: "installed",
    });
  });

  it("targets the Husky user hook instead of replacing its generated dispatcher", async () => {
    const repository = await createRepository();
    git(repository, ["config", "core.hooksPath", ".husky/_"]);
    const dispatcher = join(repository, ".husky", "_", "pre-commit");
    const userHook = join(repository, ".husky", "pre-commit");
    await mkdir(join(repository, ".husky", "_"), { recursive: true });
    await writeFile(dispatcher, "#!/bin/sh\n# husky dispatcher\n", "utf8");
    await writeFile(userHook, "npm test\n", "utf8");

    const result = await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath: await createFakeCli(repository),
    });
    expect(result).toMatchObject({
      hookPath: join(await realpath(repository), ".husky", "pre-commit"),
      manager: "husky",
    });
    expect(await readFile(dispatcher, "utf8")).toContain("husky dispatcher");
    expect(await readFile(`${userHook}.cruxcue-original`, "utf8")).toBe(
      "npm test\n",
    );
  });

  it("uses one shared default hook installation across linked worktrees", async () => {
    const parent = await mkdtemp(join(tmpdir(), "cruxcue-worktree-"));
    temporaryRepositories.push(parent);
    const repository = join(parent, "main");
    const linked = join(parent, "linked");
    await mkdir(repository, { recursive: true });
    git(repository, ["init", "-q", "--initial-branch=main"]);
    await writeFile(join(repository, "README.md"), "baseline\n", "utf8");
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
    git(repository, ["worktree", "add", "-q", "-b", "feature", linked]);

    const mainHook = await resolvePreCommitHookPath(repository);
    const linkedHook = await resolvePreCommitHookPath(linked);
    expect(linkedHook).toBe(mainHook);
    await installPreCommitHook(linked, {
      nodePath: process.execPath,
      cliPath: await createFakeCli(repository),
    });
    const second = await installPreCommitHook(repository, {
      nodePath: process.execPath,
      cliPath: await createFakeCli(repository),
    });
    expect(second.alreadyManaged).toBe(true);
  });
});
