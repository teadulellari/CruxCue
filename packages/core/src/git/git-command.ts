import { spawn } from "node:child_process";

export type GitEnvironment = Readonly<Record<string, string>>;

export interface GitCommandOptions {
  readonly cwd: string;
  readonly input?: string;
  readonly environment?: GitEnvironment | undefined;
  readonly trimOutput?: boolean;
  readonly isolateRepository?: boolean;
}

export class GitCommandError extends Error {
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(
    args: readonly string[],
    exitCode: number | null,
    stderr: string,
  ) {
    const detail = stderr.trim() || `git exited with code ${String(exitCode)}`;
    super(`Git command failed: git ${args.join(" ")}\n${detail}`);
    this.name = "GitCommandError";
    this.args = args;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export async function runGit(
  args: readonly string[],
  options: GitCommandOptions,
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const environment: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_OPTIONAL_LOCKS: "0",
        LC_ALL: "C",
        ...options.environment,
    };
    if (options.isolateRepository) {
      for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX"]) delete environment[key];
    }
    const child = spawn("git", [...args], {
      cwd: options.cwd,
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let inputError: Error | undefined;
    const hasInput = options.input !== undefined && options.input.length > 0;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      // Git may reject arguments and exit before consuming stdin. Its exit
      // status remains the authoritative failure. Windows reports EOF where
      // POSIX reports EPIPE. A successful exit must still reject failed input.
      inputError = error;
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      if (exitCode === 0) {
        if (hasInput && inputError !== undefined) { reject(inputError); return; }
        resolve(options.trimOutput === false ? stdout : stdout.trim());
        return;
      }

      reject(new GitCommandError(args, exitCode, stderr));
    });

    child.stdin.end(hasInput ? options.input : undefined);
  });
}
