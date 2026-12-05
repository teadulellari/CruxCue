import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const extensionRoot = join(root, "packages", "vscode-extension");
const extensionRequire = createRequire(join(extensionRoot, "package.json"));
const vsce = join(dirname(extensionRequire.resolve("@vscode/vsce/package.json")), "vsce");
const stagingRoot = await mkdtemp(join(tmpdir(), "cruxcue-vsix-"));
const manifest = JSON.parse(
  await readFile(join(extensionRoot, "package.json"), "utf8"),
);
const output = join(
  extensionRoot,
  `${manifest.name}-${manifest.version}.vsix`,
);
// Packaging happens outside the monorepo. Explicit, versioned URLs keep
// Marketplace images under the extension directory and tied to this release.
const repositoryUrl = manifest.repository.url.replace(/\.git$/, "");
const releaseRef = `v${manifest.version}`;
const contentUrl = `${repositoryUrl}/blob/${releaseRef}/packages/vscode-extension`;
const imagesUrl = `${repositoryUrl.replace("github.com", "raw.githubusercontent.com")}/${releaseRef}/packages/vscode-extension`;

const entries = [
  "package.json",
  "package.nls.json",
  "README.md",
  "CHANGELOG.md",
  "dist",
  "media",
];

try {
  await Promise.all(
    entries.map((entry) =>
      cp(join(extensionRoot, entry), join(stagingRoot, entry), {
        recursive: true,
      }),
    ),
  );
  await Promise.all(
    ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "SUPPORT.md", "SECURITY.md"].map((entry) =>
      cp(join(root, entry), join(stagingRoot, entry)),
    ),
  );
  await execFileAsync(
    process.execPath,
    [vsce, "package", "--no-dependencies", "--baseContentUrl", contentUrl,
      "--baseImagesUrl", imagesUrl, "--out", output],
    { cwd: stagingRoot },
  );
  process.stdout.write(`Created ${basename(output)}\n`);
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
