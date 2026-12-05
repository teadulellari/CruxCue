import { citesChangedLines } from "./evidence";
import { critiqueFailures, type QuestionQualityReviewer } from "./question-quality";

import {
  ActiveCheckSessionSchema,
  FreeTextQuestionSchema,
  type FreeTextQuestion,
  type ActiveCheckSession,
  type ChangeThesis,
  type QuestionContextPackage,
  type ReviewConcept,
  type ReviewPlan,
  type UnderstandingQuestion,
} from "../domain/schemas";
import { QuestionQualityError, buildReviewPlan } from "./review-plan";
import {
  MAXIMUM_REVIEW_QUESTION_WORDS,
  reviewWordCount,
  isLightweightReviewConcept,
  isLightweightReviewQuestion,
} from "./review-language";

export interface QuestionProvider extends Partial<QuestionQualityReviewer> {
  readonly id: string;
  readonly model: string;
  generateQuestion(
    context: QuestionContextPackage,
    guidance?: QuestionGenerationGuidance,
  ): Promise<FreeTextQuestion>;
  generateQuestions?(context: QuestionContextPackage, guidance: readonly QuestionGenerationGuidance[]): Promise<readonly FreeTextQuestion[]>;
}

export interface QuestionRephraser {
  readonly id: string;
  readonly model: string;
  rephraseQuestion(
    context: QuestionContextPackage,
    question: FreeTextQuestion,
  ): Promise<string>;
}

export interface QuestionGenerationGuidance {
  readonly knowledgeArea: FreeTextQuestion["knowledgeArea"];
  readonly ordinal: number;
  readonly total: number;
  readonly priorQuestions: readonly string[];
  readonly thesis?: ChangeThesis;
  readonly reviewConcept?: ReviewConcept;
  readonly repairFeedback?: readonly string[];
}

export const MINIMUM_BLOCKING_QUESTION_CONFIDENCE = 0.7;
export const MAXIMUM_BLOCKING_QUESTION_WORDS = MAXIMUM_REVIEW_QUESTION_WORDS;
export const MAXIMUM_REQUIRED_CONCEPTS_PER_QUESTION = 1;
export const MAXIMUM_QUESTION_REPHRASES = 2;
export const CURRENT_QUESTION_STYLE_VERSION = 8;

export interface GroundedQuestionValidationOptions {
  readonly allowPersistedCoachingQuestion?: boolean;
}

const SECOND_QUESTION_STEM =
  /\b(?:and|then)\s+(?:why|what|how|which|when|where|does|do|is|are|can|could|would|should)\b/i;
const QUESTION_TECHNICAL_METADATA =
  /(?:sha256:|\bhash\b|\blines?\s+\d|(?:^|\s)(?:[\w.-]+\/)+[\w.-]+|\b[\w-]+\.(?:[cm]?[jt]sx?|java|py|go|rs|rb|cs|c|h|cpp|hpp|kt|swift|php|vue|svelte|sql|json|ya?ml|toml|md|css|html)\b)/iu;

class QuestionSimplicityValidationError extends Error {
  constructor(detail: string) {
    super(
      `Generated Understanding Check must ask one plain question in at most ${MAXIMUM_BLOCKING_QUESTION_WORDS} words and require one short source concept. ${detail}`,
    );
    this.name = "QuestionSimplicityValidationError";
  }
}

function validateQuestionFocus(question: FreeTextQuestion): void {
  const text = question.question.trim();
  const reasons: string[] = [];
  if (!isLightweightReviewQuestion(text)) reasons.push(`Use at most 32 words and 240 characters, exactly one question mark, ordinary language, and no list/trace instruction. Received ${reviewWordCount(text)} words and ${text.length} characters`);
  if (SECOND_QUESTION_STEM.test(text)) reasons.push("Remove the second question joined by and/then; keep one understanding target");
  if (QUESTION_TECHNICAL_METADATA.test(text)) reasons.push(`Remove file paths, filenames, hashes or line numbers (matched ${JSON.stringify(text.match(QUESTION_TECHNICAL_METADATA)?.[0])})`);
  if (reasons.length) throw new QuestionSimplicityValidationError(`${reasons.join(". ")}. Rejected wording: ${JSON.stringify(text)}`);
}

function validateSpringProxyUncertainty(
  question: FreeTextQuestion,
  context: QuestionContextPackage,
): void {
  if (question.knowledgeArea !== "runtime_behavior") return;
  const hasProxyUncertainty = context.changeMap?.unknowns.some((unknown) =>
    unknown.startsWith("Spring proxy uncertainty:"),
  );
  if (hasProxyUncertainty !== true) return;
  const groundedTerms = `${question.question} ${question.requiredConcepts.join(" ")}`
    .toLowerCase()
    .replaceAll("-", " ");
  const mentionsProxy = /\bproxy|intercept|weaving|spring caching\b/u.test(
    groundedTerms,
  );
  const mentionsInvocation =
    /\bself invocation|same class|internal call|bypass\b/u.test(groundedTerms);
  if (!mentionsProxy || !mentionsInvocation) {
    throw new Error(
      "Generated runtime question must explicitly address same-class self-invocation and Spring proxy interception because cache behavior is uncertain.",
    );
  }
}

export function validateGroundedQuestion(
  candidate: unknown,
  context: QuestionContextPackage,
  options: GroundedQuestionValidationOptions = {},
): FreeTextQuestion {
  const question = FreeTextQuestionSchema.parse(candidate);
  const persistedCoachingQuestion =
    options.allowPersistedCoachingQuestion === true &&
    question.blocking === false &&
    question.confidence !== undefined &&
    question.confidence < MINIMUM_BLOCKING_QUESTION_CONFIDENCE;
  if (!question.blocking && !persistedCoachingQuestion) {
    throw new Error("Generated Understanding Check must be blocking.");
  }
  if (new Set(question.requiredConcepts).size !== question.requiredConcepts.length) {
    throw new Error("Generated question contains duplicate required concepts.");
  }
  if (
    question.requiredConcepts.length > MAXIMUM_REQUIRED_CONCEPTS_PER_QUESTION ||
    !question.requiredConcepts.every(isLightweightReviewConcept)
  ) {
    throw new QuestionSimplicityValidationError(`Use exactly one declarative requiredConcept of at most 12 words and 120 characters, without analyzer language or an instruction. Rejected concepts: ${JSON.stringify(question.requiredConcepts)}`);
  }
  validateQuestionFocus(question);
  validateSpringProxyUncertainty(question, context);
  let referencesChangedRegion = false;

  for (const evidence of question.evidence) {
    const snippet = context.snippets.find(
      (candidateSnippet) =>
        candidateSnippet.file === evidence.file &&
        candidateSnippet.contentHash === evidence.contentHash &&
        (candidateSnippet.revision ?? "after") === (evidence.revision ?? "after") &&
        candidateSnippet.symbol === evidence.symbol &&
        evidence.lineStart >= candidateSnippet.lineStart &&
        evidence.lineEnd <= candidateSnippet.lineEnd,
    );
    if (snippet === undefined) {
      throw new Error(
        `Generated question cites evidence outside the captured context: ${evidence.file}:${evidence.lineStart}-${evidence.lineEnd}.`,
      );
    }
    referencesChangedRegion ||= citesChangedLines(context, evidence);
  }

  if (!referencesChangedRegion) {
    throw new Error(
      "Generated question must cite at least one changed-region snippet.",
    );
  }

  if (
    question.confidence !== undefined &&
    question.confidence < MINIMUM_BLOCKING_QUESTION_CONFIDENCE
  ) {
    return FreeTextQuestionSchema.parse({
      ...question,
      blocking: false,
      critical: false,
    });
  }
  return question;
}

export async function generateUnderstandingQuestion(
  context: QuestionContextPackage,
  provider: QuestionProvider,
  guidance?: QuestionGenerationGuidance,
): Promise<FreeTextQuestion> {
  if (provider.id !== context.provider || provider.model !== context.model) {
    throw new Error(
      `Context was prepared for ${context.provider}/${context.model}, not ${provider.id}/${provider.model}.`,
    );
  }

  return validateQuestionForGuidance(await provider.generateQuestion(context, guidance), context, guidance);
}

export function validateQuestionForGuidance(providerCandidate: FreeTextQuestion, context: QuestionContextPackage, guidance?: QuestionGenerationGuidance): FreeTextQuestion {
  if (
    guidance?.reviewConcept !== undefined &&
    providerCandidate.knowledgeArea !== guidance.reviewConcept.knowledgeArea
  ) {
    throw new Error(
      `Generated question covered ${providerCandidate.knowledgeArea}, expected Review Plan concept ${guidance.reviewConcept.knowledgeArea}.`,
    );
  }
  const candidate = FreeTextQuestionSchema.parse({
    ...providerCandidate,
    ...(guidance?.reviewConcept === undefined ? {} : { reviewConceptId: guidance.reviewConcept.id }),
  });
  if (guidance?.reviewConcept && !candidate.evidence.every(e => guidance.reviewConcept!.evidence.some(allowed =>
    allowed.file === e.file && allowed.contentHash === e.contentHash && (allowed.revision ?? "after") === (e.revision ?? "after") &&
    allowed.symbol === e.symbol && e.lineStart >= allowed.lineStart && e.lineEnd <= allowed.lineEnd))) {
    throw new QuestionQualityError("The question cites evidence outside its selected behavior finding.");
  }
  const question = validateGroundedQuestion(candidate, context);
  if (!question.blocking || question.confidence === undefined || question.confidence < MINIMUM_BLOCKING_QUESTION_CONFIDENCE) {
    throw new QuestionQualityError("The question lacks enough evidence for a supported answer. No generic fallback was substituted.");
  }
  if (
    guidance !== undefined &&
    question.knowledgeArea !== guidance.knowledgeArea
  ) {
    throw new Error(
      `Generated question covered ${question.knowledgeArea}, expected ${guidance.knowledgeArea}.`,
    );
  }
  return FreeTextQuestionSchema.parse({
    ...question,
    critical:
      question.critical ||
      (context.risk.level === "high" &&
        ["failure_risk", "rollback"].includes(question.knowledgeArea)),
  });
}

function normalizedQuestionWording(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export async function rephraseUnderstandingQuestion(
  context: QuestionContextPackage,
  question: FreeTextQuestion,
  provider: QuestionRephraser,
): Promise<FreeTextQuestion> {
  if (provider.id !== context.provider || provider.model !== context.model) {
    throw new Error(
      `Context was prepared for ${context.provider}/${context.model}, not ${provider.id}/${provider.model}.`,
    );
  }
  const providerWording = (
    await provider.rephraseQuestion(context, question)
  ).trim();
  if (normalizedQuestionWording(providerWording) === normalizedQuestionWording(question.question)) {
    throw new QuestionQualityError("The provider returned the same wording. The original question was kept.");
  }
  return validateGroundedQuestion({ ...question, question: providerWording }, context, { allowPersistedCoachingQuestion: true });
}

function sameQuestionInvariant(
  current: FreeTextQuestion,
  replacement: FreeTextQuestion,
): boolean {
  const { question: _currentWording, ...currentInvariant } = current;
  const { question: _replacementWording, ...replacementInvariant } = replacement;
  return JSON.stringify(currentInvariant) === JSON.stringify(replacementInvariant);
}

function hasPassedQuestion(
  session: ActiveCheckSession,
  questionId: string,
): boolean {
  return (session.questionEvaluations ?? []).some(
    (evaluation) =>
      evaluation.questionId === questionId && evaluation.result.passed,
  );
}

export function applyQuestionRephrase(
  session: ActiveCheckSession,
  rephrasedQuestion: FreeTextQuestion,
  updatedAt = new Date().toISOString(),
): ActiveCheckSession {
  const validated = ActiveCheckSessionSchema.parse(session);
  if (validated.question.type !== "free_text") {
    throw new Error("Only open-ended questions can be rephrased.");
  }
  if (
    rephrasedQuestion.id !== validated.question.id ||
    !sameQuestionInvariant(validated.question, rephrasedQuestion)
  ) {
    throw new Error(
      "Rephrasing may change only the wording, not the question concept or evidence.",
    );
  }
  if (hasPassedQuestion(validated, validated.question.id)) {
    throw new Error("A passed question no longer needs rephrasing.");
  }
  const previous = validated.questionRephrases?.find(
    (entry) => entry.questionId === validated.question.id,
  );
  const count = (previous?.count ?? 0) + 1;
  if (count > MAXIMUM_QUESTION_REPHRASES) {
    throw new Error(
      `This question has already been rephrased ${MAXIMUM_QUESTION_REPHRASES} times. Report it if the concept is still unclear or unsupported.`,
    );
  }
  const questions = (validated.questions ?? [validated.question]).map(
    (question) =>
      question.id === rephrasedQuestion.id ? rephrasedQuestion : question,
  );
  const { evaluation: _evaluation, ...withoutEvaluation } = validated;
  return ActiveCheckSessionSchema.parse({
    ...withoutEvaluation,
    question: rephrasedQuestion,
    questions,
    questionRephrases: [
      ...(validated.questionRephrases ?? []).filter(
        (entry) => entry.questionId !== rephrasedQuestion.id,
      ),
      {
        questionId: rephrasedQuestion.id,
        originalQuestion:
          previous?.originalQuestion ?? validated.question.question,
        currentQuestion: rephrasedQuestion.question,
        count,
        updatedAt,
      },
    ],
  });
}

export function restoreOriginalQuestionWording(
  session: ActiveCheckSession,
  updatedAt = new Date().toISOString(),
): ActiveCheckSession {
  const validated = ActiveCheckSessionSchema.parse(session);
  if (validated.question.type !== "free_text") {
    throw new Error("Only open-ended questions have restorable wording.");
  }
  const history = validated.questionRephrases?.find(
    (entry) => entry.questionId === validated.question.id,
  );
  if (history === undefined) {
    throw new Error("This question has not been rephrased.");
  }
  const original = FreeTextQuestionSchema.parse({
    ...validated.question,
    question: history.originalQuestion,
  });
  const questions = (validated.questions ?? [validated.question]).map(
    (question) => question.id === original.id ? original : question,
  );
  const { evaluation: _evaluation, ...withoutEvaluation } = validated;
  return ActiveCheckSessionSchema.parse({
    ...withoutEvaluation,
    question: original,
    questions,
    questionRephrases: [
      ...(validated.questionRephrases ?? []).filter(
        (entry) => entry.questionId !== original.id,
      ),
      { ...history, currentQuestion: original.question, updatedAt },
    ],
  });
}

export function questionCoveragePlan(
  riskLevel: QuestionContextPackage["risk"]["level"],
): readonly FreeTextQuestion["knowledgeArea"][] {
  switch (riskLevel) {
    case "high":
      return ["intent", "failure_risk", "validation"];
    case "medium":
      return ["intent", "validation"];
    default:
      return ["intent"];
  }
}

export function ensureQuestionSetMeetsBlockingTarget(
  context: QuestionContextPackage,
  questions: readonly UnderstandingQuestion[],
  requiredBlockingQuestions: number,
): readonly FreeTextQuestion[] {
  void context;
  const nonOpenEnded = questions.filter(
    (question) => question.type !== "free_text",
  );
  if (nonOpenEnded.length > 0) {
    throw new Error(
      "Understanding Checks must contain only open-ended questions; regenerate legacy selection or ordering questions.",
    );
  }
  const result = questions as readonly FreeTextQuestion[];
  const blockingQuestions = result.filter((question) => question.blocking).length;
  if (blockingQuestions < requiredBlockingQuestions) {
    throw new Error(
      `The generated set contains ${blockingQuestions} blocking question(s), but policy requires ${requiredBlockingQuestions}.`,
    );
  }
  return [...result];
}

export interface QuestionSetPreparationOptions {
  readonly initialQuestions?: readonly FreeTextQuestion[];
  readonly onDrafts?: (questions: readonly FreeTextQuestion[]) => Promise<void>;
}

export async function generateUnderstandingQuestionSet(
  context: QuestionContextPackage,
  provider: QuestionProvider,
  thesis?: ChangeThesis,
  requiredBlockingQuestions?: number,
  suppliedReviewPlan?: ReviewPlan,
  options: QuestionSetPreparationOptions = {},
): Promise<readonly FreeTextQuestion[]> {
  if (thesis?.findings === undefined) throw new QuestionQualityError("Analyze behavior findings before generating questions.");
  const reviewThesis = thesis;
  const defaultTarget = context.risk.level === "high" ? 2 : 1;
  const reviewPlan =
    suppliedReviewPlan ??
    buildReviewPlan(
      context,
      reviewThesis,
      requiredBlockingQuestions ?? defaultTarget,
    );
  if (reviewPlan.changeId !== context.changeId) {
    throw new Error("The Review Plan does not match the captured Change Set.");
  }
  if (reviewThesis.findings !== undefined && !provider.critiqueQuestions) {
    throw new QuestionQualityError("This provider cannot assess behavior-based questions. No review was saved.");
  }
  if (provider.id !== context.provider || provider.model !== context.model) throw new Error("Provider does not match the captured context.");
  const seeded = new Map<string, FreeTextQuestion>();
  const used = new Set<string>();
  for (const concept of reviewPlan.concepts) {
    for (const question of options.initialQuestions ?? []) {
      if (used.has(question.id)) continue;
      try {
        // These are drafts, not transferred approvals. The full current set is
        // independently critiqued even when every draft can be reused.
        const validated = validateQuestionForGuidance(question, context, { knowledgeArea: concept.knowledgeArea, ordinal: 1, total: reviewPlan.concepts.length, priorQuestions: [], reviewConcept: concept });
        seeded.set(concept.id, validated); used.add(question.id); break;
      } catch { /* Changed evidence or a different target requires a fresh draft. */ }
    }
  }
  let feedback: string[] = [];
  const wordingRepairs = new Set<string>();
  let previousQuestions: FreeTextQuestion[] = [];
  let repairQuestionIds: Set<string> | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const questions: FreeTextQuestion[] = [];
    try {
      const retained = reviewPlan.concepts.map((concept, index) => {
        const previous = previousQuestions[index];
        return attempt === 0 ? seeded.get(concept.id) : previous && repairQuestionIds && !repairQuestionIds.has(previous.id) ? previous : undefined;
      });
      const guidanceFor = (concept: ReviewConcept, index: number): QuestionGenerationGuidance => ({
        knowledgeArea: concept.knowledgeArea, ordinal: index + 1, total: reviewPlan.concepts.length,
        priorQuestions: [...new Set([...questions, ...retained.filter((q): q is FreeTextQuestion => q !== undefined)].map(q => q.question))],
        thesis: reviewThesis, reviewConcept: concept, repairFeedback: feedback,
      });
      const needed = reviewPlan.concepts.flatMap((concept, index) => retained[index] ? [] : [guidanceFor(concept, index)]);
      const batch = new Map<string, FreeTextQuestion>();
      if (provider.generateQuestions && needed.length > 1) {
        const candidates = await provider.generateQuestions(context, needed);
        if (candidates.length !== needed.length || new Set(candidates.map(q => q.reviewConceptId)).size !== needed.length ||
            candidates.some(q => !needed.some(g => g.reviewConcept?.id === q.reviewConceptId))) {
          throw new QuestionQualityError("The batch must cover each selected target exactly once.");
        }
        for (const candidate of candidates) batch.set(candidate.reviewConceptId!, candidate);
      }
      for (const [index, concept] of reviewPlan.concepts.entries()) {
        const previous = retained[index];
        if (previous) { questions.push(previous); continue; }
        const guidance = guidanceFor(concept, index);
        let question: FreeTextQuestion;
        try {
          const candidate = batch.get(concept.id);
          question = candidate ? validateQuestionForGuidance(candidate, context, guidance) : await generateUnderstandingQuestion(context, provider, guidance);
        } catch (error) {
          // One wording correction per target across the entire run. This does
          // not consume the separate semantic repair or regenerate good questions.
          if (!(error instanceof QuestionSimplicityValidationError) || wordingRepairs.has(concept.id)) throw error;
          wordingRepairs.add(concept.id);
          question = await generateUnderstandingQuestion(context, provider, {
            ...guidance, repairFeedback: [...feedback, error.message],
          });
        }
        questions.push(question);
        await options.onDrafts?.(questions);
      }
      if (new Set(questions.map(q => q.id)).size !== questions.length ||
          new Set(questions.map(q => normalizedQuestionWording(q.question))).size !== questions.length) {
        throw new QuestionQualityError("Duplicate questions do not provide distinct understanding coverage.");
      }
    } catch (error) {
      // Repair local quality errors only. Transport/authentication failures must surface immediately.
      if (!(error instanceof QuestionQualityError)) throw error;
      feedback = [error.message];
      continue;
    }
    const critique = provider.critiqueQuestions
      ? await provider.critiqueQuestions(context, reviewPlan, questions)
      : undefined;
    feedback = critique ? critiqueFailures(critique, questions) : [];
    if (feedback.length === 0) return ensureQuestionSetMeetsBlockingTarget(context, questions, reviewPlan.requiredQuestionCount);
    previousQuestions = questions;
    const rejected = critique?.questions.filter(q => !q.expectedAnswerSupported || !q.supported || !q.important || !q.answerable || !q.alignedWithFinding || !q.distinct).map(q => q.questionId) ?? [];
    const allAssessed = critique?.questions.length === questions.length && new Set(critique.questions.map(q => q.questionId)).size === questions.length && questions.every(q => critique.questions.some(r => r.questionId === q.id));
    repairQuestionIds = allAssessed && !critique?.missedCriticalBehavior && rejected.length > 0 ? new Set(rejected) : undefined;
  }
  throw new QuestionQualityError(`Questions were still unsupported, repetitive, or misaligned after one repair: ${feedback.join("; ")} No review was saved. Supply missing context or narrow the Change Set and retry.`);
}
