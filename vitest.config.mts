import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: [{
      find: /^@cruxcue\/core\/product$/,
      replacement: fileURLToPath(new URL("./packages/core/src/product.ts", import.meta.url)),
    }],
  },
  test: {
    include: ["packages/core/src/**/*.test.ts", "packages/vscode-extension/src/**/*.test.ts"],
    // Git-heavy integration tests create repositories, commits, hooks, and
    // worktrees. Five seconds is too small on loaded CI and contributor hosts.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
