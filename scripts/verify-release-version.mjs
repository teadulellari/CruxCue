import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME;
if (tag === undefined || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
  throw new Error("Provide a semantic release tag such as v0.4.23.");
}
const expectedVersion = tag.slice(1);
const manifests = [
  "package.json",
  "packages/core/package.json",
  "packages/cli/package.json",
  "packages/vscode-extension/package.json",
];

for (const file of manifests) {
  const manifest = JSON.parse(await readFile(resolve(root, file), "utf8"));
  if (manifest.version !== expectedVersion) {
    throw new Error(
      `${file} is ${String(manifest.version)}, but the release tag is ${tag}.`,
    );
  }
}

const productSource = await readFile(
  resolve(root, "packages/core/src/product.ts"),
  "utf8",
);
if (!productSource.includes(`version: "${expectedVersion}"`)) {
  throw new Error(`Runtime product metadata does not match ${tag}.`);
}
process.stdout.write(`Release versions match ${tag}.\n`);
