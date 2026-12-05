import { createHash } from "node:crypto";
import { z } from "zod";
import { ChangeThesisSchema, FreeTextQuestionSchema, type FreeTextQuestion, type QuestionContextPackage, type ReviewPlan } from "../domain/schemas";
import { runGit } from "../git/git-command";
import { readVersionedJson, writeVersionedJson } from "../storage/versioned-json-store";
import { generateChangeThesis, validateGroundedChangeThesis, type ChangeThesisProvider } from "./change-thesis";
import { buildReviewPlan } from "./review-plan";
import { CURRENT_QUESTION_STYLE_VERSION, generateUnderstandingQuestionSet, validateQuestionForGuidance, type QuestionProvider } from "./question-provider";

const PIPELINE_VERSION = 1;
const EntrySchema = z.object({
  key: z.string(), scope: z.string(), thesis: ChangeThesisSchema,
  questions: z.array(FreeTextQuestionSchema).max(3), approved: z.boolean(),
}).strict();
const CacheSchema = z.object({ version: z.literal(1), entries: z.array(EntrySchema).max(3) }).strict();
type CacheEntry = z.infer<typeof EntrySchema>;
export type PreparationStage = "analysis" | "drafting" | "quality" | "cache";
export interface PreparationProgress { stage: PreparationStage; elapsedMs: number; }
export interface PreparationTiming { stage: PreparationStage; durationMs: number; }
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function validateSavedQuestions(context: QuestionContextPackage, plan: ReviewPlan, questions: readonly FreeTextQuestion[]): FreeTextQuestion[] {
  if (questions.length !== plan.concepts.length || new Set(questions.map(q => q.id)).size !== questions.length) throw new Error("Incomplete cached review.");
  return plan.concepts.map((concept, ordinal) => {
    const question = questions.find(q => q.reviewConceptId === concept.id);
    if (!question) throw new Error("Cached question target changed.");
    return validateQuestionForGuidance(question, context, { reviewConcept: concept, knowledgeArea: concept.knowledgeArea, ordinal, total: plan.concepts.length, priorQuestions: [] });
  });
}

/** Cache is worktree-local and bounded. A changed snapshot always gets a fresh
 * thesis/ranking and a whole-change critique, even when old drafts are reusable. */
export async function prepareUnderstandingReview(context: QuestionContextPackage, options: {
  workingDirectory: string;
  policy: unknown;
  requiredQuestions: number;
  createProvider: () => Promise<QuestionProvider & ChangeThesisProvider>;
  signal?: AbortSignal;
  onProgress?: (progress: PreparationProgress) => void;
}) {
  const started = performance.now();
  const timings: PreparationTiming[] = [];
  const check = () => options.signal?.throwIfAborted();
  const measure = async <T>(stage: PreparationStage, action: () => Promise<T>): Promise<T> => {
    check(); options.onProgress?.({ stage, elapsedMs: Math.round(performance.now() - started) });
    const before = performance.now();
    try { const result = await action(); check(); return result; }
    finally { timings.push({ stage, durationMs: Math.round(performance.now() - before) }); }
  };
  const path = await runGit(["rev-parse", "--path-format=absolute", "--git-path", "cruxcue/preparation-cache.json"], { cwd: options.workingDirectory });
  const scope = hash({ pipeline: PIPELINE_VERSION, style: CURRENT_QUESTION_STYLE_VERSION, provider: context.provider, model: context.model, goal: context.workContext, policy: options.policy, required: options.requiredQuestions });
  const key = hash({ scope, context });
  let entries: CacheEntry[] = [];
  try { entries = (await readVersionedJson(path, "preparation-cache", CacheSchema)).entries; }
  catch { /* Missing/corrupt cache is a miss, never a reason to trust stale data. */ }
  check();
  let cached = entries.find(e => e.key === key && e.scope === scope);
  if (cached) {
    try {
      const thesis = validateGroundedChangeThesis(cached.thesis, context);
      const reviewPlan = buildReviewPlan(context, thesis, options.requiredQuestions);
      if (cached.approved) {
        const questions = validateSavedQuestions(context, reviewPlan, cached.questions);
        options.onProgress?.({ stage: "cache", elapsedMs: Math.round(performance.now() - started) });
        return { thesis, reviewPlan, questions, cacheHit: true, reusedDrafts: questions.length, timings, durationMs: Math.round(performance.now() - started) };
      }
    } catch { entries = entries.filter(e => e !== cached); cached = undefined; }
  }
  const provider = await options.createProvider();
  check();
  if (provider.id !== context.provider || provider.model !== context.model) {
    throw new Error("The provider changed after context approval. Refresh before preparing questions.");
  }
  const thesis = cached?.thesis ?? await measure("analysis", () => generateChangeThesis(context, provider));
  const reviewPlan = buildReviewPlan(context, thesis, options.requiredQuestions);
  let current: CacheEntry = { key, scope, thesis, questions: cached?.questions ?? [], approved: false };
  const save = async () => {
    check();
    entries = [current, ...entries.filter(e => e.key !== key)].slice(0, 3);
    await writeVersionedJson(path, "preparation-cache", CacheSchema.parse({ version: 1, entries }));
    check();
  };
  const seeds = entries.filter(e => e.scope === scope).flatMap(e => e.questions);
  await save(); // A cancelled request can resume after the expensive analysis.
  let draftingCalls = 0;
  const observed: QuestionProvider = {
    id: provider.id, model: provider.model,
    generateQuestion: (c, g) => { draftingCalls++; return measure("drafting", () => provider.generateQuestion(c, g)); },
    ...(provider.generateQuestions ? { generateQuestions: (c: QuestionContextPackage, g: Parameters<NonNullable<QuestionProvider["generateQuestions"]>>[1]) => {
      draftingCalls += g.length; return measure("drafting", () => provider.generateQuestions!(c, g));
    } } : {}),
    ...(provider.critiqueQuestions ? { critiqueQuestions: (c: QuestionContextPackage, p: ReviewPlan, q: readonly FreeTextQuestion[]) => measure("quality", () => provider.critiqueQuestions!(c, p, q)) } : {}),
  };
  const questions = await generateUnderstandingQuestionSet(context, observed, thesis, options.requiredQuestions, reviewPlan, {
    initialQuestions: seeds,
    onDrafts: async drafts => { current = { ...current, questions: [...drafts] }; await save(); },
  });
  check();
  current = { ...current, questions: [...questions], approved: true };
  await save();
  return { thesis, reviewPlan, questions, cacheHit: false, reusedDrafts: Math.max(0, questions.length - draftingCalls), timings, durationMs: Math.round(performance.now() - started) };
}
