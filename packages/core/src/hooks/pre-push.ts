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
import type {
  HookManager,
  InstallPreCommitHookOptions,
  PreCommitHookStatus,
  PreCommitHookUninstallResult,
} from "./pre-commit";

const MANAGED_MARKER = "# CRUXCUE-MANAGED-PRE-PUSH v1";

export interface PrePushHookInstallResult {
  readonly hookPath: string;
  readonly backupPath?: string;
  readonly manager: HookManager;
  readonly preservedExistingHook: boolean;
  readonly alreadyManaged: boolean;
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

protocol_file=$(mktemp "${"${TMPDIR:-/tmp}"}/cruxcue-pre-push.XXXXXX") || exit 1
trap 'rm -f "$protocol_file"' EXIT HUP INT TERM
chmod 600 "$protocol_file" || exit 1
cat > "$protocol_file" || exit 1

original_hook=${shellQuote(backupPath)}
if [ -x "$original_hook" ]; then
  "$original_hook" "$@" < "$protocol_file"
  original_status=$?
  if [ "$original_status" -ne 0 ]; then
    exit "$original_status"
  fi
fi

${shellQuote(options.nodePath)} ${shellQuote(options.cliPath)} verify-push --remote "$1" < "$protocol_file"
cruxcue_status=$?
if [ "$cruxcue_status" -ne 0 ]; then
  echo "CruxCue blocked this push: one or more outgoing commits are unverified." >&2
  echo "Follow the offending-commit recovery instructions, then retry the exact push." >&2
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
    if (error instanceof GitCommandError && error.exitCode === 1) return undefined;
    throw error;
  }
}

async function resolveTarget(workingDirectory: string): Promise<{
  readonly hookPath: string;
  readonly manager: HookManager;
}> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const custom = await configuredHooksPath(repositoryRoot);
  if (custom !== undefined) {
    if (basename(custom) === "_" && basename(dirname(custom)) === ".husky") {
      return {
        hookPath: resolve(dirname(custom), "pre-push"),
        manager: "husky",
      };
    }
    return {
      hookPath: resolve(custom, "pre-push"),
      manager: basename(custom).startsWith(".husky") ? "husky" : "standard",
    };
  }
  return {
    hookPath: await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-push"],
      { cwd: repositoryRoot },
    ),
    manager: "standard",
  };
}

function managerFromContents(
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

export async function inspectPrePushHook(
  workingDirectory: string,
): Promise<PreCommitHookStatus> {
  const target = await resolveTarget(workingDirectory);
  const backupPath = `${target.hookPath}.cruxcue-original`;
  const [hookExists, backupExists] = await Promise.all([
    exists(target.hookPath),
    exists(backupPath),
  ]);
  const contents = hookExists ? await readFile(target.hookPath, "utf8") : undefined;
  const managedHookExists = contents?.includes(MANAGED_MARKER) ?? false;
  return {
    hookPath: target.hookPath,
    backupPath,
    manager: managerFromContents(target.manager, contents),
    state: managedHookExists
      ? "installed"
      : !hookExists && backupExists
        ? "repairable"
        : hookExists && backupExists
          ? "conflict"
          : "not_installed",
    managedHookExists,
    backupExists,
  };
}

export async function installPrePushHook(
  workingDirectory: string,
  options: InstallPreCommitHookOptions,
): Promise<PrePushHookInstallResult> {
  if (!isAbsolute(options.nodePath) || !isAbsolute(options.cliPath)) {
    throw new Error("Hook runtime and CLI paths must be absolute.");
  }
  const target = await resolveTarget(workingDirectory);
  const hookPath = target.hookPath;
  const backupPath = `${hookPath}.cruxcue-original`;
  await mkdir(dirname(hookPath), { recursive: true, mode: 0o700 });
  return await withLocalStateLock(hookPath, async () => {
    const rollbackMigration = await migrateLegacyHook(hookPath, MANAGED_MARKER);
    const hookExists = await exists(hookPath);
    const backupExists = await exists(backupPath);
    const current = hookExists ? await readFile(hookPath, "utf8") : undefined;
    const alreadyManaged = current?.includes(MANAGED_MARKER) ?? false;
    if (!alreadyManaged && hookExists && backupExists) {
      throw new Error(
        `Cannot install safely because both an unmanaged hook and a CruxCue backup exist: ${hookPath}`,
      );
    }
    let preservedExistingHook = !hookExists && backupExists;
    if (hookExists && !alreadyManaged) {
      const stats = await lstat(hookPath);
      if (!stats.isFile() && !stats.isSymbolicLink()) {
        throw new Error(`Existing pre-push hook is not a file: ${hookPath}`);
      }
      await rename(hookPath, backupPath);
      preservedExistingHook = true;
    } else if (alreadyManaged && backupExists) {
      preservedExistingHook = true;
    }
    try {
      await writePrivateFileAtomically(hookPath, hookScript(backupPath, options));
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
      manager: managerFromContents(target.manager, current),
      preservedExistingHook,
      alreadyManaged,
    };
  });
}

export async function uninstallPrePushHook(
  workingDirectory: string,
): Promise<PreCommitHookUninstallResult> {
  const hookPath = (await resolveTarget(workingDirectory)).hookPath;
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
      throw new Error(`Refusing to remove an unmanaged pre-push hook: ${hookPath}`);
    }
    await unlink(hookPath);
    if (backupExists) {
      await rename(backupPath, hookPath);
      return { hookPath, restoredBackup: true, alreadyUninstalled: false };
    }
    return { hookPath, restoredBackup: false, alreadyUninstalled: false };
  });
}
