import {
  ActiveCheckQuestionExplanationSchema,
  ActiveCheckSessionSchema,
  type ActiveCheckSession,
  type FreeTextQuestion,
  type QuestionContextPackage,
} from "../domain/schemas";
import { validateGroundedQuestion } from "./question-provider";
import {
  isLightweightRevealedAnswer,
  simpleConceptExplanation,
} from "./review-language";

export interface QuestionExplainer {
  readonly id: string;
  readonly model: string;
  explainQuestion(
    context: QuestionContextPackage,
    question: FreeTextQuestion,
  ): Promise<string>;
}

export async function explainUnderstandingQuestion(
  context: QuestionContextPackage,
  question: FreeTextQuestion,
  provider: QuestionExplainer,
): Promise<string> {
  if (provider.id !== context.provider || provider.model !== context.model) {
    throw new Error(
      `Context was prepared for ${context.provider}/${context.model}, not ${provider.id}/${provider.model}.`,
    );
  }
  validateGroundedQuestion(question, context, {
    allowPersistedCoachingQuestion: true,
  });
  const candidate = (await provider.explainQuestion(context, question)).trim();
  const explanation = isLightweightRevealedAnswer(candidate)
    ? candidate
    : simpleConceptExplanation(question.requiredConcepts[0] ?? "");
  return ActiveCheckQuestionExplanationSchema.shape.explanation.parse(explanation);
}

export function recordQuestionExplanation(
  session: ActiveCheckSession,
  explanation: string,
  revealedAt = new Date().toISOString(),
): ActiveCheckSession {
  const validated = ActiveCheckSessionSchema.parse(session);
  if (validated.question.type !== "free_text") {
    throw new Error("Only open-ended questions have a written explanation.");
  }
  if (
    validated.evaluation?.result.passed === true ||
    (validated.questionEvaluations ?? []).some(
      (evaluation) =>
        evaluation.questionId === validated.question.id &&
        evaluation.result.passed,
    )
  ) {
    throw new Error("A passed question no longer needs an explanation.");
  }
  const entry = ActiveCheckQuestionExplanationSchema.parse({
    questionId: validated.question.id,
    explanation,
    revealedAt,
  });
  const { evaluation: _evaluation, ...withoutCurrentEvaluation } = validated;
  return ActiveCheckSessionSchema.parse({
    ...withoutCurrentEvaluation,
    questionExplanations: [
      ...(validated.questionExplanations ?? []).filter(
        (candidate) => candidate.questionId !== validated.question.id,
      ),
      entry,
    ],
  });
}
