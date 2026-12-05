import { z } from "zod";
import type { FreeTextQuestion, QuestionContextPackage, ReviewPlan } from "../domain/schemas";

export const QuestionSetCritiqueSchema = z.object({
  questions: z.array(z.object({
    questionId: z.string().min(1),
    sourceAnswer: z.string().min(1).max(600),
    expectedAnswerSupported: z.boolean(),
    supported: z.boolean(),
    important: z.boolean(),
    answerable: z.boolean(),
    alignedWithFinding: z.boolean(),
    distinct: z.boolean(),
    reason: z.string().min(1).max(500),
  }).strict()).max(3),
  coversSelectedFindings: z.boolean(),
  missedCriticalBehavior: z.boolean(),
  reason: z.string().min(1).max(800),
}).strict();
export type QuestionSetCritique = z.infer<typeof QuestionSetCritiqueSchema>;
export interface QuestionQualityReviewer {
  critiqueQuestions(context: QuestionContextPackage, plan: ReviewPlan, questions: readonly FreeTextQuestion[]): Promise<QuestionSetCritique>;
}

export function critiqueFailures(candidate: unknown, questions: readonly FreeTextQuestion[]): string[] {
  const critique = QuestionSetCritiqueSchema.parse(candidate);
  const ids = new Set(critique.questions.map(q => q.questionId));
  if (ids.size !== questions.length || critique.questions.length !== questions.length || questions.some(q => !ids.has(q.id))) {
    return ["The quality review did not assess every question exactly once."];
  }
  const failures = critique.questions.filter(q => !q.expectedAnswerSupported || !q.supported || !q.important || !q.answerable || !q.alignedWithFinding || !q.distinct)
    .map(q => `${q.questionId}: ${q.reason} Source-derived answer: ${q.sourceAnswer}`);
  if (!critique.coversSelectedFindings || critique.missedCriticalBehavior) failures.push(critique.reason);
  return failures;
}

export async function assertQuestionSetQuality(context: QuestionContextPackage, plan: ReviewPlan, questions: readonly FreeTextQuestion[], reviewer: Partial<QuestionQualityReviewer>): Promise<void> {
  if (!reviewer.critiqueQuestions) throw new Error("This provider cannot assess question quality. The existing review was kept.");
  const failures = critiqueFailures(await reviewer.critiqueQuestions(context, plan, questions), questions);
  if (failures.length) throw new Error(`Question quality check failed: ${failures.join("; ")} The existing review was kept.`);
}
