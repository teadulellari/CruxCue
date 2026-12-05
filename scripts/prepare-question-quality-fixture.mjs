import { readFile, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const available = ["payment-retry", "removed-authorization", "response-compatibility", "cosmetic-distraction", "missing-context", "mixed-priorities"];
const name = process.argv[2];
if (!available.includes(name)) throw new Error(`Choose a fixture: ${available.join(", ")}`);
const fixture = JSON.parse(await readFile(new URL(`../fixtures/question-quality/${name}.json`, import.meta.url), "utf8"));
const root = await mkdtemp(join(tmpdir(), `cruxcue-quality-${name}-`));
const environment = { ...process.env, GIT_CONFIG_COUNT: "0", GIT_CONFIG_NOSYSTEM: "1" };
for (const key of ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_PREFIX", "GIT_CEILING_DIRECTORIES"]) delete environment[key];
const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", env: environment });
async function files(contents) {
  for (const [name, content] of Object.entries(contents)) {
    const path = resolve(root, name);
    const within = relative(root, path);
    if (!within || within === ".." || within.startsWith(`..${sep}`) || isAbsolute(within)) throw new Error("Fixture path escapes repository");
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, content);
  }
}
git("init", "-q"); await files(fixture.before); git("add", ".");
git("-c", "user.name=CruxCue Quality", "-c", "user.email=quality@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "baseline");
// The VS Code workflow reviews unstaged changes; keep the real index at baseline.
await files(fixture.after);
await writeFile(join(root, ".git/info/exclude"), ".vscode/\n");
await mkdir(join(root, ".vscode"));
await writeFile(join(root, ".vscode/settings.json"), JSON.stringify({ "cruxcue.reviewGoal": fixture.goal }, null, 2));
process.stdout.write(JSON.stringify({ repository: root, goal: fixture.goal, expected: fixture.expected, reject: fixture.reject, note: "Unstaged fixture prepared locally. No provider called, hook installed, or commit gate bypassed." }, null, 2) + "\n");
