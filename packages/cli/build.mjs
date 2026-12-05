import { copyFile, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const packageDirectory = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = join(packageDirectory, "..", "..");
const coreRequire = createRequire(
  join(repositoryRoot, "packages", "core", "package.json"),
);
const outputDirectory = join(packageDirectory, "dist");
const assetDirectory = join(outputDirectory, "assets");

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(assetDirectory, { recursive: true });
await build({
  entryPoints: [join(packageDirectory, "src", "index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: [
    "web-tree-sitter/web-tree-sitter.wasm",
    "tree-sitter-java/tree-sitter-java.wasm",
  ],
  outfile: join(outputDirectory, "index.js"),
  sourcemap: false,
  legalComments: "external",
});

await Promise.all([
  copyFile(
    coreRequire.resolve("web-tree-sitter/web-tree-sitter.wasm"),
    join(assetDirectory, "web-tree-sitter.wasm"),
  ),
  copyFile(
    coreRequire.resolve("tree-sitter-java/tree-sitter-java.wasm"),
    join(assetDirectory, "tree-sitter-java.wasm"),
  ),
  copyFile(
    join(repositoryRoot, "THIRD_PARTY_NOTICES.md"),
    join(outputDirectory, "THIRD_PARTY_NOTICES.md"),
  ),
  copyFile(join(repositoryRoot, "LICENSE"), join(outputDirectory, "LICENSE")),
  copyFile(join(repositoryRoot, "NOTICE"), join(outputDirectory, "NOTICE")),
]);
