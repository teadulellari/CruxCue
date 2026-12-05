import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { analyzeStagedChanges } from "./staged-analysis";
import { buildQuestionContextPackage } from "../ai/context-package";
import { withSelectedWorkingTreeRegionCandidateIndex, listWorkingTreeChangeRegions } from "../git/working-tree-candidate";
import { validateGroundedQuestion } from "../ai/question-provider";
const repositories: string[] = [];
function git(root: string, ...args: string[]) { return execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }).trim(); }
async function fixture(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "cruxcue-evidence-")); repositories.push(root);
  git(root, "init", "-q");
  for (const [path, content] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), content); }
  git(root, "add", "."); git(root, "-c", "user.name=Evidence Tests", "-c", "user.email=test@example.invalid", "commit", "-qm", "baseline");
  return root;
}
async function context(root: string) {
  return await buildQuestionContextPackage(await analyzeStagedChanges(root), { provider: "fake", model: "test" });
}
afterEach(async () => { await Promise.all(repositories.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it("captures a removed authorization line and the resulting function, with exact line numbers", async () => {
  const root = await fixture({ "service.py": "\n\ndef handle(user):\n    check_permission(user)\n    return delete_records()\n" });
  await writeFile(join(root, "service.py"), "\n\ndef handle(user):\n    return delete_records()\n"); git(root, "add", ".");
  const captured = await context(root);
  const before = captured.snippets.find(s => s.revision === "before")!;
  const after = captured.snippets.find(s => s.revision !== "before")!;
  expect(before.changedLines).toEqual([{ start: 4, end: 4 }]);
  expect(before.content.split("\n")[4 - before.lineStart]).toBe("    check_permission(user)");
  expect(after.contextOnly).toBe(true); expect(after.changedLines).toEqual([]);
  expect(after.content).not.toContain("check_permission"); expect(after.content).toContain("delete_records");
  expect(captured.coverage?.complete).toBe(true);
  const q = { id: "removed", type: "free_text", blocking: true, critical: false, knowledgeArea: "failure_risk", question: "Who can delete records after this change?", requiredConcepts: ["Deletion no longer checks permissions"], evidence: [{ file: before.file, symbol: before.symbol, revision: "before", lineStart: 4, lineEnd: 4, contentHash: before.contentHash }] };
  expect(validateGroundedQuestion(q, captured).evidence[0]?.revision).toBe("before");
  expect(() => validateGroundedQuestion({ ...q, evidence: [{ ...q.evidence[0], revision: "after" }] }, captured)).toThrow("outside the captured context");
});

it("captures completely deleted files, and both paths of a rename", async () => {
  const root = await fixture({ "validation.py": "def validate(x):\n    assert x > 0\n", "old.py": "def value():\n    return 1\n" });
  await rm(join(root, "validation.py")); await rename(join(root, "old.py"), join(root, "new.py")); git(root, "add", "-A");
  const captured = await context(root);
  expect(captured.snippets).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: "validation.py", revision: "before", changeType: "deleted" }),
    expect.objectContaining({ file: "old.py", revision: "before", changeType: "deleted" }),
    expect.objectContaining({ file: "new.py", changeType: "added" }),
  ]));
  expect(captured.coverage?.complete).toBe(true);
});

it("includes every changed Java method, not only the smallest one", async () => {
  const original = "class Accounts {\n int label() { return 1; }\n void erase() {\n  authorize();\n  deleteSelected();\n  audit();\n }\n}\n";
  const root = await fixture({ "Accounts.java": original });
  await writeFile(join(root, "Accounts.java"), original.replace("return 1", "return 2").replace("deleteSelected()", "deleteAll()")); git(root, "add", ".");
  const analysis = await analyzeStagedChanges(root);
  expect(analysis.javaChanges.map(s => s.symbolName)).toEqual(expect.arrayContaining(["label", "erase"]));
  const captured = await context(root);
  expect(captured.snippets.filter(s => s.revision !== "before").map(s => s.content).join("\n")).toContain("deleteAll()");
  expect(captured.snippets.filter(s => s.revision === "before").map(s => s.content).join("\n")).toContain("deleteSelected()");
});

it("keeps a change after line 200 of a Java method, and the entire tail of a large added hunk", async () => {
  const original = ["class Large {", " void execute() {", ...Array.from({ length: 260 }, (_, i) => `  step(${i});`), " }", "}"].join("\n");
  const root = await fixture({ "Large.java": original });
  await writeFile(join(root, "Large.java"), original.replace("step(255)", "deleteAllRecords()"));
  await writeFile(join(root, "bulk.py"), Array.from({ length: 420 }, (_, i) => `value_${i} = ${i}`).join("\n")); git(root, "add", ".");
  const captured = await context(root);
  expect(captured.snippets.some(s => s.file === "Large.java" && s.revision !== "before" && s.content.includes("deleteAllRecords()"))).toBe(true);
  const chunks = captured.snippets.filter(s => s.file === "bulk.py");
  expect(chunks.some(s => s.content.includes("value_419 = 419"))).toBe(true);
  expect(chunks.every(s => s.content.split("\n").length <= 200)).toBe(true);
  const lines = new Set(chunks.flatMap(s => (s.changedLines ?? []).flatMap(r => Array.from({ length: r.end - r.start + 1 }, (_, i) => i + r.start))));
  expect(lines.size).toBe(420);
});

it("retains universal evidence when Java syntax is incomplete", async () => {
  const root = await fixture({ "Broken.java": "class Broken { void work() {} }\n" });
  await writeFile(join(root, "Broken.java"), "class Broken { void work() { deleteAll(\n"); git(root, "add", ".");
  const analysis = await analyzeStagedChanges(root);
  expect(analysis.sourceChanges.some(s => s.analyzer === "universal" && s.source.includes("deleteAll("))).toBe(true);
  expect((await context(root)).coverage?.complete).toBe(true);
});

it("refuses a complete-review context when a selected binary or ignored source file is missing", async () => {
  const root = await fixture({ "service.py": "value = 1\n", ".cruxcueignore": "private.py\n" });
  await writeFile(join(root, "service.py"), "value = 2\n"); await writeFile(join(root, "image.bin"), Buffer.from([0, 1, 2])); await writeFile(join(root, "private.py"), "secret = 'not-for-provider'\n"); git(root, "add", ".");
  const analysis = await analyzeStagedChanges(root);
  expect(analysis.coverage?.complete).toBe(false);
  expect(analysis.coverage?.omissions.map(o => o.file)).toEqual(expect.arrayContaining(["image.bin", "private.py"]));
  await expect(context(root)).rejects.toThrow("Review evidence is incomplete");
});

it("rejects oversized complete contexts instead of silently truncating changed lines", async () => {
  const root = await fixture({ "service.py": "value = 1\n" });
  await writeFile(join(root, "service.py"), `value = '${"x".repeat(270_000)}'\n`); git(root, "add", ".");
  await expect(context(root)).rejects.toThrow("256,000-byte limit");
});

it("uses the private selected index for after evidence, excluding unselected and unstaged edits", async () => {
  const original = ["def first():", "    return 1", ...Array.from({ length: 50 }, () => "# gap"), "def second():", "    return 2"].join("\n");
  const root = await fixture({ "service.py": original });
  await writeFile(join(root, "service.py"), original.replace("return 1", "return 10").replace("return 2", "return 999"));
  const regions = await listWorkingTreeChangeRegions(root, ["service.py"]);
  expect(regions.length).toBe(2);
  await withSelectedWorkingTreeRegionCandidateIndex(root, [regions[0]!], async ({ repositoryRoot, environment }) => {
    const analysis = await analyzeStagedChanges(repositoryRoot, { environment });
    const captured = await buildQuestionContextPackage(analysis, { provider: "fake", model: "test", gitEnvironment: environment });
    expect(captured.snippets.map(s => s.content).join("\n")).not.toContain("999");
    expect(captured.snippets.some(s => s.revision !== "before" && s.content.includes("return 10"))).toBe(true);
  });
  expect(git(root, "diff", "--cached")).toBe("");
  expect(await readFile(join(root, "service.py"), "utf8")).toContain("999");
});

it("does not downgrade an ignored source-only change to a documentation skip", async () => {
  const root = await fixture({ "private.py": "value = 1\n", ".cruxcueignore": "private.py\n" });
  await writeFile(join(root, "private.py"), "value = 2\n"); git(root, "add", ".");
  const analysis = await analyzeStagedChanges(root);
  expect(analysis.risk.level).not.toBe("low");
  expect(analysis.coverage?.complete).toBe(false);
  await expect(context(root)).rejects.toThrow("Review evidence is incomplete");
});

it("looks up related code in the selected index without including privacy-excluded or unstaged content", async () => {
  const root = await fixture({
    "checkout.ts": "export const checkout = () => chargeOnce('old');\n",
    "payments.ts": "export function chargeOnce(key) { return ledger.claim(key); }\n",
    "private.ts": "export function chargeOnce(key) { return privateCredential; }\n",
    ".cruxcueignore": "private.ts\n",
  });
  await writeFile(join(root, "checkout.ts"), "export const checkout = () => chargeOnce('new');\n"); git(root, "add", "checkout.ts");
  await writeFile(join(root, "payments.ts"), "UNSTAGED_SECRET_SHOULD_NOT_APPEAR\n");
  const captured = await context(root);
  expect(captured.snippets).toContainEqual(expect.objectContaining({ kind: "related_source", file: "payments.ts", content: expect.stringContaining("ledger.claim") }));
  expect(captured.snippets.some(s => s.file === "private.ts")).toBe(false);
  expect(JSON.stringify(captured)).not.toContain("UNSTAGED_SECRET_SHOULD_NOT_APPEAR");
  expect(captured.supportingLimitations?.join(" ")).toContain("does not prove a runtime dependency");
});

it("selects relevant test content beyond the first 200 lines and redacts a supplied goal", async () => {
  const root = await fixture({ "calculator.ts": "export function calculate_total(items) { return items.length; }\n",
    "calculator.test.ts": [...Array.from({ length: 260 }, () => "// unrelated setup"), "it('calculate_total', () => expect(calculate_total([])).toBe(0));"].join("\n") });
  await writeFile(join(root, "calculator.ts"), "export function calculate_total(items) { return items.length * 2; }\n"); git(root, "add", "calculator.ts");
  const captured = await buildQuestionContextPackage(await analyzeStagedChanges(root), { provider: "fake", model: "test", goal: "Double totals; api_key=sk-or-v1-" + "a".repeat(64) });
  expect(captured.snippets.some(s => s.kind === "relevant_test" && s.lineStart > 200 && s.content.includes("calculate_total"))).toBe(true);
  expect(captured.workContext?.goal).toContain("Double totals");
  expect(JSON.stringify(captured.workContext)).not.toContain("a".repeat(64));
});
