import { build } from "esbuild";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const packageDirectory = dirname(fileURLToPath(import.meta.url));
const coreRequire = createRequire(
  join(packageDirectory, "..", "core", "package.json"),
);
const assetDirectory = join(packageDirectory, "dist", "assets");

await rm(join(packageDirectory, "dist"), { recursive: true, force: true });

await build({
  entryPoints: [join(packageDirectory, "src/extension.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: [
    "vscode",
    "web-tree-sitter/web-tree-sitter.wasm",
    "tree-sitter-java/tree-sitter-java.wasm",
  ],
  outfile: join(packageDirectory, "dist/extension.js"),
  sourcemap: false,
});

await build({
  entryPoints: [join(packageDirectory, "../cli/src/index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["web-tree-sitter/web-tree-sitter.wasm", "tree-sitter-java/tree-sitter-java.wasm"],
  outfile: join(packageDirectory, "dist/cli.js"),
  sourcemap: false,
});

await mkdir(assetDirectory, { recursive: true });
await Promise.all([
  copyFile(
    coreRequire.resolve("web-tree-sitter/web-tree-sitter.wasm"),
    join(assetDirectory, "web-tree-sitter.wasm"),
  ),
  copyFile(
    coreRequire.resolve("tree-sitter-java/tree-sitter-java.wasm"),
    join(assetDirectory, "tree-sitter-java.wasm"),
  ),
]);
