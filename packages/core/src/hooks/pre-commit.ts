import { migrateLegacyHook } from "./legacy-migration";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  rename,
  unlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";

import { GitCommandError, runGit } from "../git/git-command";
import {
  withLocalStateLock,
  writePrivateFileAtomically,
} from "../storage/versioned-json-store";

const MANAGED_MARKER = "# CRUXCUE-MANAGED-PRE-COMMIT v1";

export interface InstallPreCommitHookOptions {
  readonly nodePath: string;
  readonly cliPath: string;
}

export interface PreCommitHookInstallResult {
  readonly hookPath: string;
  readonly backupPath?: string;
  readonly manager: HookManager;
  readonly preservedExistingHook: boolean;
  readonly alreadyManaged: boolean;
}

export type HookManager = "standard" | "husky" | "lefthook" | "pre-commit";

export interface PreCommitHookStatus {
  readonly hookPath: string;
  readonly backupPath: string;
  readonly manager: HookManager;
  readonly state: "not_installed" | "installed" | "repairable" | "conflict";
  readonly managedHookExists: boolean;
  readonly backupExists: boolean;
}

export interface PreCommitHookUninstallResult {
  readonly hookPath: string;
  readonly restoredBackup: boolean;
  readonly alreadyUninstalled: boolean;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function hookScript(
  backupPath: string,
  options: InstallPreCommitHookOptions,
): string {
  return `#!/bin/sh
${MANAGED_MARKER}

original_hook=${shellQuote(backupPath)}
if [ -x "$original_hook" ]; then
  "$original_hook" "$@"
  original_status=$?
  if [ "$original_status" -ne 0 ]; then
    exit "$original_status"
  fi
fi

${shellQuote(options.nodePath)} ${shellQuote(options.cliPath)} commit-gate
cruxcue_status=$?
if [ "$cruxcue_status" -ne 0 ]; then
  echo "CruxCue blocked this commit: no valid receipt or one-use bypass was accepted." >&2
  echo "Complete the Understanding Check or create an explicit bypass, then retry." >&2
  exit "$cruxcue_status"
fi

exit 0
`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return false;
    throw error;
  }
}

async function configuredHooksPath(
  repositoryRoot: string,
): Promise<string | undefined> {
  try {
    const configured = await runGit(
      ["config", "--path", "--get", "core.hooksPath"],
      { cwd: repositoryRoot },
    );
    return isAbsolute(configured)
      ? configured
      : resolve(repositoryRoot, configured);
  } catch (error) {
    if (error instanceof GitCommandError && error.exitCode === 1) {
      return undefined;
    }
    throw error;
  }
}

async function resolveHookTarget(workingDirectory: string): Promise<{
  readonly hookPath: string;
  readonly manager: HookManager;
}> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const customHooksPath = await configuredHooksPath(repositoryRoot);
  if (customHooksPath !== undefined) {
    // Husky v9 points Git at .husky/_ and dispatches to .husky/<hook-name>.
    // Managing that user hook avoids changing the generated dispatcher's $0.
    if (
      basename(customHooksPath) === "_" &&
      basename(dirname(customHooksPath)) === ".husky"
    ) {
      return {
        hookPath: resolve(dirname(customHooksPath), "pre-commit"),
        manager: "husky",
      };
    }
    return {
      hookPath: resolve(customHooksPath, "pre-commit"),
      manager: basename(customHooksPath).startsWith(".husky")
        ? "husky"
        : "standard",
    };
  }
  return {
    hookPath: await runGit(
      [
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "hooks/pre-commit",
      ],
      { cwd: repositoryRoot },
    ),
    manager: "standard",
  };
}

function managerFromHookContents(
  fallback: HookManager,
  contents: string | undefined,
): HookManager {
  if (fallback === "husky" || contents === undefined) return fallback;
  const lower = contents.toLowerCase();
  if (lower.includes("lefthook")) return "lefthook";
  if (lower.includes("pre_commit") || lower.includes("pre-commit.com")) {
    return "pre-commit";
  }
  return fallback;
}

export async function resolvePreCommitHookPath(
  workingDirectory: string,
): Promise<string> {
  return (await resolveHookTarget(workingDirectory)).hookPath;
}

export async function inspectPreCommitHook(
  workingDirectory: string,
): Promise<PreCommitHookStatus> {
  const target = await resolveHookTarget(workingDirectory);
  const backupPath = `${target.hookPath}.cruxcue-original`;
  const [hookExists, backupExists] = await Promise.all([
    exists(target.hookPath),
    exists(backupPath),
  ]);
  let contents: string | undefined;
  let managedHookExists = false;
  if (hookExists) {
    contents = await readFile(target.hookPath, "utf8");
    managedHookExists = contents.includes(MANAGED_MARKER);
  }
  const state = managedHookExists
    ? "installed"
    : !hookExists && backupExists
      ? "repairable"
      : hookExists && backupExists
        ? "conflict"
        : "not_installed";
  return {
    hookPath: target.hookPath,
    backupPath,
    manager: managerFromHookContents(target.manager, contents),
    state,
    managedHookExists,
    backupExists,
  };
}

export async function installPreCommitHook(
  workingDirectory: string,
  options: InstallPreCommitHookOptions,
): Promise<PreCommitHookInstallResult> {
  if (!isAbsolute(options.nodePath) || !isAbsolute(options.cliPath)) {
    throw new Error("Hook runtime and CLI paths must be absolute.");
  }

  const target = await resolveHookTarget(workingDirectory);
  const hookPath = target.hookPath;
  const backupPath = `${hookPath}.cruxcue-original`;
  await mkdir(dirname(hookPath), { recursive: true, mode: 0o700 });

  return await withLocalStateLock(hookPath, async () => {
    const rollbackMigration = await migrateLegacyHook(hookPath, MANAGED_MARKER);
    const hookExists = await exists(hookPath);
    const backupExists = await exists(backupPath);
    let alreadyManaged = false;
    let current: string | undefined;
    if (hookExists) {
      current = await readFile(hookPath, "utf8");
      alreadyManaged = current.includes(MANAGED_MARKER);
    }
    if (!alreadyManaged && hookExists && backupExists) {
      throw new Error(
        `Cannot install safely because both an unmanaged hook and a CruxCue backup exist: ${hookPath}`,
      );
    }

    let preservedExistingHook = !hookExists && backupExists;
    if (hookExists && !alreadyManaged) {
      const hookStats = await lstat(hookPath);
      if (!hookStats.isFile() && !hookStats.isSymbolicLink()) {
        throw new Error(`Existing pre-commit hook is not a file: ${hookPath}`);
      }
      await rename(hookPath, backupPath);
      preservedExistingHook = true;
    } else if (alreadyManaged && backupExists) {
      preservedExistingHook = true;
    }

    try {
      await writePrivateFileAtomically(
        hookPath,
        hookScript(backupPath, options),
      );
      await chmod(hookPath, 0o755);
    } catch (error) {
      if (preservedExistingHook && !(await exists(hookPath))) {
        await rename(backupPath, hookPath);
      }
      await rollbackMigration();
      throw error;
    }

    return {
      hookPath,
      ...(preservedExistingHook ? { backupPath } : {}),
      manager: managerFromHookContents(target.manager, current),
      preservedExistingHook,
      alreadyManaged,
    };
  });
}

export async function uninstallPreCommitHook(
  workingDirectory: string,
): Promise<PreCommitHookUninstallResult> {
  const hookPath = await resolvePreCommitHookPath(workingDirectory);
  const backupPath = `${hookPath}.cruxcue-original`;
  return await withLocalStateLock(hookPath, async () => {
    const [hookExists, backupExists] = await Promise.all([
      exists(hookPath),
      exists(backupPath),
    ]);
    if (!hookExists) {
      if (backupExists) {
        await rename(backupPath, hookPath);
        return { hookPath, restoredBackup: true, alreadyUninstalled: false };
      }
      return { hookPath, restoredBackup: false, alreadyUninstalled: true };
    }

    const current = await readFile(hookPath, "utf8");
    if (!current.includes(MANAGED_MARKER)) {
      throw new Error(
        `Refusing to remove an unmanaged pre-commit hook: ${hookPath}`,
      );
    }
    await unlink(hookPath);
    if (backupExists) {
      await rename(backupPath, hookPath);
      return { hookPath, restoredBackup: true, alreadyUninstalled: false };
    }
    return { hookPath, restoredBackup: false, alreadyUninstalled: false };
  });
}
