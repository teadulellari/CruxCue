import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const extensionRoot = join(root, "packages", "vscode-extension");
const extensionRequire = createRequire(join(extensionRoot, "package.json"));
const { runVSCodeCommand } = extensionRequire("@vscode/test-electron");
const manifest = JSON.parse(
  await readFile(join(extensionRoot, "package.json"), "utf8"),
);
const vsix = join(extensionRoot, `${manifest.name}-${manifest.version}.vsix`);
const temporaryRoot = await mkdtemp(join(tmpdir(), "cruxcue-vsix-install-"));
const extensionsDirectory = join(temporaryRoot, "extensions");
const userDataDirectory = join(temporaryRoot, "user-data");
const common = [
  "--extensions-dir",
  extensionsDirectory,
  "--user-data-dir",
  userDataDirectory,
];

try {
  await runVSCodeCommand(
    ["--install-extension", vsix, "--force", ...common],
    { version: "stable" },
  );
  const listed = await runVSCodeCommand(
    ["--list-extensions", "--show-versions", ...common],
    { version: "stable" },
  );
  const expected = `${manifest.publisher}.${manifest.name}@${manifest.version}`;
  if (!listed.stdout.split(/\r?\n/).includes(expected)) {
    throw new Error(`Clean VS Code profile did not list ${expected}.`);
  }
  process.stdout.write(`Clean VSIX install passed for ${expected}.\n`);
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
