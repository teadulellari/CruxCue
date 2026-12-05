import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { npmCommand } from "./npm-command.mjs";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const temporaryRoot = await mkdtemp(join(tmpdir(), "cruxcue-clean-install-"));
const artifacts = join(temporaryRoot, "artifacts");
const installRoot = join(temporaryRoot, "install");
const repository = join(temporaryRoot, "repository");
const npmCache = join(temporaryRoot, "npm-cache");
const expectedVersion = JSON.parse(
  await readFile(resolve(root, "packages/cli/package.json"), "utf8"),
).version;

async function run(command, args, options = {}) {
  const invocation = command === "npm" ? npmCommand(args) : [command, args];
  return execFileAsync(...invocation, {
    encoding: "utf8",
    ...options,
  });
}

try {
  await Promise.all([
    mkdir(artifacts, { recursive: true }),
    mkdir(installRoot, { recursive: true }),
    mkdir(repository, { recursive: true }),
  ]);
  const packed = await run(
    "npm",
    [
      "pack",
      resolve(root, "packages/cli"),
      "--pack-destination",
      artifacts,
      "--cache",
      npmCache,
      "--json",
    ],
    { cwd: root },
  );
  const packageName = JSON.parse(packed.stdout)[0]?.filename;
  if (typeof packageName !== "string") throw new Error("npm pack returned no filename.");
  const tarball = join(artifacts, packageName);
  await run(
    "npm",
    [
      "install",
      "--prefix",
      installRoot,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      npmCache,
      tarball,
    ],
    { cwd: temporaryRoot },
  );

  const executable = join(installRoot, "node_modules", ".bin", "cruxcue");
  const installedCli = join(installRoot, "node_modules", "cruxcue", "dist", "index.js");
  const runCli = (args, options) => process.platform === "win32"
    ? run(process.execPath, [installedCli, ...args], options)
    : run(executable, args, options);
  const version = (await runCli(["--version"])).stdout.trim();
  if (version !== expectedVersion) {
    throw new Error(
      `Installed CLI version ${version} does not match package version ${expectedVersion}.`,
    );
  }

  await run("git", ["init", "-q", "--initial-branch=main"], { cwd: repository });
  const source = join(repository, "calculator.ts");
  const javaSource = join(repository, "src", "PriceService.java");
  await mkdir(join(repository, "src"), { recursive: true });
  await writeFile(source, "export const total = (a: number, b: number) => a * b;\n");
  await writeFile(
    javaSource,
    "public class PriceService {\n  public int total(int price, int quantity) { return price * quantity; }\n}\n",
  );
  await run("git", ["add", "calculator.ts", "src/PriceService.java"], {
    cwd: repository,
  });
  await run(
    "git",
    [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=install@cruxcue.invalid",
      "commit",
      "-qm",
      "baseline",
    ],
    { cwd: repository },
  );
  await writeFile(
    source,
    "export const total = (a: number, b: number) => Math.round(a * b);\n",
  );
  await writeFile(
    javaSource,
    "public class PriceService {\n  public int total(int price, int quantity) { return Math.multiplyExact(price, quantity); }\n}\n",
  );
  await run("git", ["add", "calculator.ts", "src/PriceService.java"], {
    cwd: repository,
  });
  const analysis = JSON.parse(
    (await runCli(["analyze", "--json"], { cwd: repository })).stdout,
  );
  if (
    !analysis.sourceChanges?.some(change => change.file === "calculator.ts" && change.language === "typescript" && change.revision !== "before") ||
    !analysis.sourceChanges?.some(change => change.file === "calculator.ts" && change.revision === "before") ||
    analysis.coverage?.complete !== true ||
    analysis.javaChanges?.[0]?.className !== "PriceService"
  ) {
    throw new Error("Installed CLI did not analyze TypeScript and Java in the clean repository.");
  }

  const initialized = JSON.parse(
    (await runCli(["init", "--json"], { cwd: repository })).stdout,
  );
  if (
    initialized.signingKeyReady !== true ||
    typeof initialized.hooks?.preCommit?.hookPath !== "string" ||
    typeof initialized.hooks?.prePush?.hookPath !== "string"
  ) {
    throw new Error("Installed CLI did not initialize its Git hooks and signing key.");
  }
  process.stdout.write(`Clean install passed for cruxcue@${version}.\n`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
