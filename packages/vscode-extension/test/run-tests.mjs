import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { runTests } from "@vscode/test-electron";

const execFileAsync = promisify(execFile);
const testDirectory = dirname(fileURLToPath(import.meta.url));
const extensionDevelopmentPath = resolve(testDirectory, "..");
const extensionTestsPath = join(testDirectory, "suite", "index.cjs");
const workspacePath = await mkdtemp(join(tmpdir(), "cruxcue-extension-host-"));

async function git(...args) {
  await execFileAsync("git", args, { cwd: workspacePath });
}

try {
  await git("init", "--initial-branch=main");
  await git("config", "user.name", "CruxCue Tests");
  await git("config", "user.email", "tests@cruxcue.invalid");
  await writeFile(
    join(workspacePath, "calculator.ts"),
    "export function total(price: number, quantity: number): number {\n  return price * quantity;\n}\n",
  );
  await git("add", "calculator.ts");
  await git("commit", "-m", "fixture baseline");
  await writeFile(
    join(workspacePath, "calculator.ts"),
    "export function total(price: number, quantity: number): number {\n  if (quantity < 1) throw new Error(\"quantity must be positive\");\n  return price * quantity;\n}\n",
  );

  const secondRepository = join(workspacePath, "second-repository");
  await mkdir(secondRepository);
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd: secondRepository });
  const workspaceFile = join(workspacePath, "audit.code-workspace");
  await writeFile(workspaceFile, JSON.stringify({ folders: [{ path: workspacePath }, { path: secondRepository }] }));
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath,
    extensionTestsEnv: { GIT_CONFIG_COUNT: "0" },
    launchArgs: [
      workspaceFile,
      "--disable-extensions",
      "--disable-workspace-trust",
      "--skip-welcome",
      "--skip-release-notes",
    ],
  });
} finally {
  await rm(workspacePath, { recursive: true, force: true });
}
