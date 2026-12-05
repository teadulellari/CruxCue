import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { prepareUnderstandingReview } from "./review-preparation";
import { withPreparationBudget } from "./preparation-budget";
import { captured, finding, fixtureThesis, passingCritique } from "./quality-test-fixtures";
import { workContextFromGoal } from "./context-package";
import { referenceForSnippet } from "./evidence";
import type { FreeTextQuestion, QuestionContextPackage } from "../domain/schemas";
import type { QuestionGenerationGuidance } from "./question-provider";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); vi.useRealTimers(); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "cruxcue-preparation-")); roots.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  const provider = {
    id: "fake", model: "test",
    generateChangeThesis: vi.fn(async (c: QuestionContextPackage) => ({ ...fixtureThesis(c), findings: [finding({ evidence: c.snippets.slice(1).map(referenceForSnippet) })] })),
    generateQuestion: vi.fn(async (_c: QuestionContextPackage, g?: QuestionGenerationGuidance): Promise<FreeTextQuestion> => ({
      id: "retry-question", type: "free_text", blocking: true, critical: true, knowledgeArea: "failure_risk",
      question: "What prevents a timed-out payment retry from charging twice?", requiredConcepts: [finding().requiredConcept],
      evidence: g!.reviewConcept!.evidence, confidence: 0.9,
    })),
    critiqueQuestions: vi.fn(async (_c: QuestionContextPackage, _p: unknown, qs: readonly FreeTextQuestion[]) => passingCritique(qs)),
  };
  const options = { workingDirectory: root, policy: { version: 1 }, requiredQuestions: 1, createProvider: vi.fn(async () => provider) };
  return { root, provider, options };
}

it("loads a completed exact snapshot with zero AI requests, even across cache reloads", async () => {
  const { options, provider } = await setup();
  const first = await prepareUnderstandingReview(captured, options);
  const warm = await prepareUnderstandingReview(captured, options);
  expect(warm.cacheHit).toBe(true); expect(warm.questions).toEqual(first.questions);
  expect(options.createProvider).toHaveBeenCalledTimes(1);
  expect(provider.critiqueQuestions).toHaveBeenCalledTimes(1);
  expect(first.timings.map(t => t.stage)).toEqual(["analysis", "drafting", "quality"]);
});
it("reuses unchanged drafts after a cosmetic edit but reruns whole-change analysis and critique", async () => {
  const { options, provider } = await setup();
  await prepareUnderstandingReview(captured, options);
  const changed = { ...captured, changeId: `sha256:${"f".repeat(64)}`, snippets: captured.snippets.map((s, i) => i ? s : { ...s, content: "color = 'red'", contentHash: `sha256:${"f".repeat(64)}` }) };
  const result = await prepareUnderstandingReview(changed, options);
  expect(result.cacheHit).toBe(false); expect(result.reusedDrafts).toBe(1);
  expect(provider.generateChangeThesis).toHaveBeenCalledTimes(2);
  expect(provider.generateQuestion).toHaveBeenCalledTimes(1);
  expect(provider.critiqueQuestions).toHaveBeenLastCalledWith(changed, expect.anything(), expect.anything());
});
it("regenerates when supporting source changes even if changeId was incorrectly unchanged", async () => {
  const { options, provider } = await setup();
  await prepareUnderstandingReview(captured, options);
  const changed = { ...captured, snippets: captured.snippets.map((s, i) => i !== 3 ? s : { ...s, content: "-- no unique index", contentHash: `sha256:${"f".repeat(64)}` }) };
  await prepareUnderstandingReview(changed, options);
  expect(provider.generateQuestion).toHaveBeenCalledTimes(2);
  expect(provider.generateChangeThesis).toHaveBeenCalledTimes(2);
});
it("invalidates reuse after policy, goal, or provider model changes", async () => {
  const { options, provider } = await setup();
  await prepareUnderstandingReview(captured, options);
  await prepareUnderstandingReview(captured, { ...options, policy: { version: 2 } });
  provider.model = "new-model";
  await prepareUnderstandingReview({ ...captured, model: provider.model }, options);
  await prepareUnderstandingReview({ ...captured, model: provider.model, workContext: workContextFromGoal("Protect account boundaries")! }, options);
  expect(provider.generateQuestion).toHaveBeenCalledTimes(4);
});
it("keeps analysis and drafts after a provider failure without treating them as approved", async () => {
  const { options, provider } = await setup();
  provider.critiqueQuestions.mockRejectedValueOnce(new Error("Provider offline"));
  await expect(prepareUnderstandingReview(captured, options)).rejects.toThrow("Provider offline");
  const next = await prepareUnderstandingReview(captured, options);
  expect(next.cacheHit).toBe(false);
  expect(provider.generateChangeThesis).toHaveBeenCalledTimes(1);
  expect(provider.generateQuestion).toHaveBeenCalledTimes(1);
  expect(provider.critiqueQuestions).toHaveBeenCalledTimes(2);
});
it("does not accept reused drafts that fail the current semantic review", async () => {
  const { options, provider } = await setup();
  await prepareUnderstandingReview(captured, options);
  provider.critiqueQuestions.mockImplementation(async (_c, _p, qs) => ({ ...passingCritique(qs), missedCriticalBehavior: true, reason: "A newly changed caller breaks the guarantee." }));
  await expect(prepareUnderstandingReview({ ...captured, changeId: `sha256:${"f".repeat(64)}` }, options)).rejects.toThrow("No review was saved");
});
it("treats corrupt cache as a miss and bounds storage to three snapshots", async () => {
  const { root, options, provider } = await setup();
  await prepareUnderstandingReview(captured, options);
  const path = join(root, ".git/cruxcue/preparation-cache.json");
  await writeFile(path, "invalid");
  expect((await prepareUnderstandingReview(captured, options)).cacheHit).toBe(false);
  for (const letter of ["b", "c", "d", "e"]) await prepareUnderstandingReview({ ...captured, changeId: `sha256:${letter.repeat(64)}` }, options);
  expect(JSON.parse(await readFile(path, "utf8")).payload.entries).toHaveLength(3);
  expect(provider.generateChangeThesis).toHaveBeenCalledTimes(6);
});
it("stops the entire run at its deadline and rejects late completion", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  let childSignal!: AbortSignal;
  const pending = withPreparationBudget(undefined, 100, async signal => {
    childSignal = signal;
    await new Promise<void>(resolve => { release = resolve; });
    signal.throwIfAborted();
    return "too late";
  });
  const rejected = expect(pending).rejects.toThrow("second limit");
  await vi.advanceTimersByTimeAsync(101); await rejected;
  expect(childSignal.aborted).toBe(true);
  release(); await Promise.resolve();
});
it("propagates explicit cancellation without waiting for the deadline", async () => {
  const controller = new AbortController();
  const pending = withPreparationBudget(controller.signal, 90000, async signal => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const rejected = expect(pending).rejects.toThrow("Stopped by user");
  controller.abort(new Error("Stopped by user")); await rejected;
});

it("keeps only a checkpoint when cancellation arrives during drafting and resumes without repeating analysis", async () => {
  const { options, provider, root } = await setup();
  const controller = new AbortController();
  await expect(prepareUnderstandingReview(captured, { ...options, signal: controller.signal, onProgress: p => {
    if (p.stage === "drafting") controller.abort(new Error("User stopped preparation"));
  } })).rejects.toThrow("User stopped preparation");
  const saved = JSON.parse(await readFile(join(root, ".git/cruxcue/preparation-cache.json"), "utf8"));
  expect(saved.payload.entries[0].approved).toBe(false);
  expect(saved.payload.entries[0].questions).toEqual([]);
  await prepareUnderstandingReview(captured, options);
  expect(provider.generateChangeThesis).toHaveBeenCalledTimes(1);
  expect(provider.critiqueQuestions).toHaveBeenCalledTimes(1);
});

it("checks provider identity before any remote analysis", async () => {
  const { options, provider } = await setup();
  provider.id = "different-provider";
  await expect(prepareUnderstandingReview(captured, options)).rejects.toThrow("provider changed");
  expect(provider.generateChangeThesis).not.toHaveBeenCalled();
});
