import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { resolveRepositoryRoot, resolveSelectedRepository } from "./repository-target";
const directories: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "cruxcue-target-")); directories.push(root);
  execFileSync("git", ["init", "-q", root]);
  await mkdir(join(root, "src")); await writeFile(join(root, "src/a.ts"), "export {};\n");
  return await realpath(root);
}
afterEach(async () => { await Promise.all(directories.splice(0).map(p => rm(p, { recursive: true, force: true }))); });
it("resolves the selected repository instead of a different workspace root", async () => {
  const first = await fixture(); const second = await fixture();
  expect(await resolveSelectedRepository([join(second, "src/a.ts")])).toBe(second);
  expect(await resolveRepositoryRoot(join(first, "src"))).toBe(first);
  const saved = process.env.GIT_DIR;
  try {
    process.env.GIT_DIR = join(first, ".git");
    expect(await resolveSelectedRepository([join(second, "src/a.ts")])).toBe(second);
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved;
  }
  expect(await resolveSelectedRepository([join(second, "removed-directory/file.ts")])).toBe(second);
  await expect(resolveSelectedRepository([join(first, "src/a.ts"), join(second, "src/a.ts")])).rejects.toThrow("multiple repositories");
});
it("rejects parent/nested mixed selections and supports deleted files", async () => {
  const root = await fixture(); const nested = join(root, "nested"); await mkdir(nested);
  execFileSync("git", ["init", "-q", nested]);
  expect(await resolveSelectedRepository([join(nested, "deleted.ts")])).toBe(nested);
  await expect(resolveSelectedRepository([join(root, "src/a.ts"), join(nested, "deleted.ts")])).rejects.toThrow("multiple repositories");
  await expect(resolveSelectedRepository([])).rejects.toThrow("Select files");
});
