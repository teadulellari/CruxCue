import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { installPreCommitHook, uninstallPreCommitHook } from "./pre-commit";
import { installPrePushHook, uninstallPrePushHook } from "./pre-push";
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(p => rm(p, { recursive: true, force: true }))); });
for (const kind of ["pre-commit", "pre-push"] as const) {
  const install = kind === "pre-commit" ? installPreCommitHook : installPrePushHook;
  const uninstall = kind === "pre-commit" ? uninstallPreCommitHook : uninstallPrePushHook;
  async function fixture(nested: boolean) {
    const temp = await mkdtemp(join(tmpdir(), "cruxcue-upgrade-")); dirs.push(temp);
    const root = await realpath(temp); execFileSync("git", ["init", "-q", root]);
    const hook = join(root, ".git/hooks", kind);
    const legacy = `#!/bin/sh\n# VIBECHECK-MANAGED-${kind.toUpperCase()} v1\necho legacy >> "$HOOK_LOG"\nexit 1\n`;
    const original = '#!/bin/sh\necho original >> "$HOOK_LOG"\n';
    await writeFile(hook, nested ? `#!/bin/sh\n# CRUXCUE-MANAGED-${kind.toUpperCase()} v1\n` : legacy, { mode: 0o755 });
    if (nested) await writeFile(`${hook}.cruxcue-original`, legacy, { mode: 0o755 });
    await writeFile(`${hook}.vibecheck-original`, original, { mode: 0o755 });
    const cli = join(root, "cli.cjs"); await writeFile(cli, 'require("fs").appendFileSync(process.env.HOOK_LOG, "new\\n");');
    return { root, hook, cli, original };
  }
  for (const nested of [false, true]) it.runIf(process.platform !== "win32")(`${kind}: migrates ${nested ? "a duplicate chain" : "the old wrapper"} and preserves the original exactly once`, async () => {
    const f = await fixture(nested); const options = { nodePath: process.execPath, cliPath: f.cli };
    await install(f.root, options); await install(f.root, options);
    const log = join(f.root, "calls");
    const result = spawnSync(f.hook, ["origin"], { input: "", env: { ...process.env, HOOK_LOG: log } });
    expect(result.status).toBe(0); expect(await readFile(log, "utf8")).toBe("original\nnew\n");
    await uninstall(f.root); expect(await readFile(f.hook, "utf8")).toBe(f.original);
  });
  it(`${kind}: does not overwrite conflicting backups`, async () => {
    const f = await fixture(false); await writeFile(`${f.hook}.cruxcue-original`, "unrelated");
    const before = await readFile(f.hook, "utf8");
    await expect(install(f.root, { nodePath: process.execPath, cliPath: f.cli })).rejects.toThrow("Conflicting");
    expect(await readFile(f.hook, "utf8")).toBe(before);
    expect(await readFile(`${f.hook}.vibecheck-original`, "utf8")).toBe(f.original);
  });
}
