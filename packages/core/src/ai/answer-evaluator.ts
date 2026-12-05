import {
  ActiveCheckDraftSchema,
  ActiveCheckSessionSchema,
  AnswerSubmissionSchema,
  AnswerEvaluationSchema,
  type ActiveCheckSession,
  type ActiveCheckDraft,
  type AnswerSubmission,
  type AnswerEvaluation,
  type FreeTextQuestion,
  type QuestionContextPackage,
  type SelectionQuestion,
  type OrderingQuestion,
  type UnderstandingQuestion,
} from "../domain/schemas";
import { isLightweightCoachingCopy } from "./review-language";

export interface AnswerEvaluator {
  readonly id: string;
  readonly model: string;
  evaluateAnswer(
    context: QuestionContextPackage,
    question: FreeTextQuestion,
    answer: string,
  ): Promise<AnswerEvaluation>;
}

export interface RecordedAnswerAttempt {
  readonly session: ActiveCheckSession;
  readonly evaluation: AnswerEvaluation;
  readonly hintLevel?: 1 | 2 | 3;
  readonly requiresRestatement: boolean;
  readonly completed: boolean;
  readonly advancedToNextQuestion: boolean;
  readonly nextQuestionAvailable: boolean;
}

export interface RecordAnswerAttemptOptions {
  readonly advanceOnPass?: boolean;
  readonly submission?: AnswerSubmission;
}

function validatedSubmission(
  submission: AnswerSubmission | undefined,
  question: UnderstandingQuestion,
): AnswerSubmission | undefined {
  if (submission === undefined) return undefined;
  const validated = AnswerSubmissionSchema.parse(submission);
  if (
    (question.type === "free_text") !== (validated.type === "free_text")
  ) {
    throw new Error("The submitted answer type does not match the question.");
  }
  return validated;
}

function applyHintLadder(
  evaluation: AnswerEvaluation,
  question: UnderstandingQuestion,
  attemptNumber: number,
): {
  readonly evaluation: AnswerEvaluation;
  readonly hintLevel?: 1 | 2 | 3;
  readonly requiresRestatement: boolean;
} {
  if (evaluation.passed) {
    return { evaluation, requiresRestatement: false };
  }
  const evidence = question.evidence[0];
  if (attemptNumber === 1) {
    return {
      evaluation: AnswerEvaluationSchema.parse({
        ...evaluation,
        hint:
          evaluation.hint ??
          "What should be different after this change?",
      }),
      hintLevel: 1,
      requiresRestatement: false,
    };
  }
  if (attemptNumber === 2) {
    return {
      evaluation: AnswerEvaluationSchema.parse({
        ...evaluation,
        hint:
          evidence === undefined
            ? "Focus on the main behavior introduced by the change."
            : "Open the cited evidence and focus on the changed behavior.",
      }),
      hintLevel: 2,
      requiresRestatement: false,
    };
  }
  return {
    evaluation: AnswerEvaluationSchema.parse({
      ...evaluation,
      hint:
        "Use Show answer if you are stuck, then restate the main idea in your own words.",
    }),
    hintLevel: 3,
    requiresRestatement: true,
  };
}

export function recordAnswerAttempt(
  session: ActiveCheckSession,
  candidate: AnswerEvaluation,
  evaluatedAt = new Date().toISOString(),
  options: RecordAnswerAttemptOptions = {},
): RecordedAnswerAttempt {
  const validatedSession = ActiveCheckSessionSchema.parse(session);
  const validatedEvaluation = validateAnswerEvaluation(
    candidate,
    validatedSession.question,
  );
  const submission = validatedSubmission(
    options.submission,
    validatedSession.question,
  );
  const coached = applyHintLadder(
    validatedEvaluation,
    validatedSession.question,
    (validatedSession.attempts?.filter(
      (attempt) =>
        attempt.result.questionId === validatedSession.question.id,
    ).length ?? 0) + 1,
  );
  const attempt = {
    evaluatedAt,
    result: coached.evaluation,
    ...(coached.hintLevel === undefined
      ? {}
      : { hintLevel: coached.hintLevel }),
    requiresRestatement: coached.requiresRestatement,
  };
  const questions = validatedSession.questions ?? [validatedSession.question];
  const previousEvaluations = validatedSession.questionEvaluations ?? [];
  const questionEvaluations = coached.evaluation.passed
    ? [
        ...previousEvaluations.filter(
          (evaluation) => evaluation.questionId !== validatedSession.question.id,
        ),
        {
          questionId: validatedSession.question.id,
          evaluatedAt,
          result: coached.evaluation,
          ...(submission === undefined ? {} : { submission }),
        },
      ]
    : previousEvaluations;
  const nextQuestion = coached.evaluation.passed
    ? questions.find(
        (question) =>
          question.blocking &&
          !questionEvaluations.some(
            (evaluation) =>
              evaluation.questionId === question.id && evaluation.result.passed,
          ),
      )
    : undefined;
  const nextQuestionAvailable = nextQuestion !== undefined;
  const advancedToNextQuestion =
    nextQuestionAvailable && (options.advanceOnPass ?? true);
  const blockingQuestions = questions.filter((question) => question.blocking);
  const completed =
    coached.evaluation.passed &&
    blockingQuestions.length > 0 &&
    blockingQuestions.every((question) =>
      questionEvaluations.some(
        (evaluation) =>
          evaluation.questionId === question.id && evaluation.result.passed,
      ),
    );
  const attempts = [...(validatedSession.attempts ?? []), attempt];
  let nextSession: ActiveCheckSession;
  if (!advancedToNextQuestion) {
    nextSession = ActiveCheckSessionSchema.parse({
      ...validatedSession,
      questions,
      evaluation: { evaluatedAt, result: coached.evaluation },
      attempts,
      questionEvaluations,
    });
  } else {
    const { evaluation: _previousEvaluation, ...withoutEvaluation } =
      validatedSession;
    nextSession = ActiveCheckSessionSchema.parse({
      ...withoutEvaluation,
      questions,
      question: nextQuestion,
      attempts,
      questionEvaluations,
    });
  }
  return {
    session: nextSession,
    evaluation: coached.evaluation,
    ...(coached.hintLevel === undefined
      ? {}
      : { hintLevel: coached.hintLevel }),
    requiresRestatement: coached.requiresRestatement,
    completed,
    advancedToNextQuestion,
    nextQuestionAvailable,
  };
}

export function continueToNextQuestion(
  session: ActiveCheckSession,
): ActiveCheckSession {
  const validatedSession = ActiveCheckSessionSchema.parse(session);
  const questions = validatedSession.questions ?? [validatedSession.question];
  const passedQuestionIds = new Set(
    (validatedSession.questionEvaluations ?? [])
      .filter((evaluation) => evaluation.result.passed)
      .map((evaluation) => evaluation.questionId),
  );
  if (validatedSession.question.blocking) {
    if (
      validatedSession.evaluation?.result.questionId !==
        validatedSession.question.id ||
      validatedSession.evaluation.result.passed !== true
    ) {
      throw new Error("Pass the current required question before continuing.");
    }
    if (!passedQuestionIds.has(validatedSession.question.id)) {
      throw new Error("The current pass was not recorded in the question set.");
    }
  }
  const nextQuestion = questions.find(
    (question) => question.blocking && !passedQuestionIds.has(question.id),
  );
  if (nextQuestion === undefined) {
    throw new Error("No unanswered blocking question remains.");
  }
  const { evaluation: _evaluation, ...withoutEvaluation } = validatedSession;
  return ActiveCheckSessionSchema.parse({
    ...withoutEvaluation,
    question: nextQuestion,
    questions,
  });
}

export function saveQuestionDraft(
  session: ActiveCheckSession,
  draft: ActiveCheckDraft,
): ActiveCheckSession {
  const validatedSession = ActiveCheckSessionSchema.parse(session);
  const validatedDraft = ActiveCheckDraftSchema.parse(draft);
  const questions = validatedSession.questions ?? [validatedSession.question];
  const question = questions.find(
    (candidate) => candidate.id === validatedDraft.questionId,
  );
  if (question === undefined) {
    throw new Error("The draft refers to a question outside this saved check.");
  }
  if (
    (question.type === "free_text") !==
    (validatedDraft.type === "free_text")
  ) {
    throw new Error("The draft type does not match the saved question.");
  }
  return ActiveCheckSessionSchema.parse({
    ...validatedSession,
    drafts: [
      ...(validatedSession.drafts ?? []).filter(
        (candidate) => candidate.questionId !== validatedDraft.questionId,
      ),
      validatedDraft,
    ],
  });
}

export function selectCheckQuestion(
  session: ActiveCheckSession,
  questionId: string,
): ActiveCheckSession {
  const validatedSession = ActiveCheckSessionSchema.parse(session);
  const questions = validatedSession.questions ?? [validatedSession.question];
  const question = questions.find((candidate) => candidate.id === questionId);
  if (question === undefined) {
    throw new Error("The requested question is outside this saved check.");
  }
  const savedEvaluation = validatedSession.questionEvaluations?.find(
    (candidate) =>
      candidate.questionId === question.id && candidate.result.passed,
  );
  if (
    question.id !== validatedSession.question.id &&
    savedEvaluation === undefined
  ) {
    throw new Error("Future unanswered questions cannot be opened early.");
  }
  const { evaluation: _evaluation, ...withoutEvaluation } = validatedSession;
  return ActiveCheckSessionSchema.parse({
    ...withoutEvaluation,
    question,
    questions,
    ...(savedEvaluation === undefined
      ? {}
      : {
          evaluation: {
            evaluatedAt: savedEvaluation.evaluatedAt,
            result: savedEvaluation.result,
          },
        }),
  });
}

export function validateAnswerEvaluation(
  candidate: unknown,
  question: UnderstandingQuestion,
): AnswerEvaluation {
  const evaluation = AnswerEvaluationSchema.parse(candidate);
  if (evaluation.questionId !== question.id) {
    throw new Error("Answer evaluation refers to a different question.");
  }

  const expected = new Set(question.requiredConcepts);
  const covered = new Set(evaluation.coveredConcepts);
  const missing = new Set(evaluation.missingConcepts);
  if (
    covered.size !== evaluation.coveredConcepts.length ||
    missing.size !== evaluation.missingConcepts.length
  ) {
    throw new Error("Answer evaluation contains duplicate concepts.");
  }

  for (const concept of [...covered, ...missing]) {
    if (!expected.has(concept)) {
      throw new Error(
        `Answer evaluation introduced an unknown concept: ${concept}.`,
      );
    }
  }
  for (const concept of expected) {
    if (covered.has(concept) === missing.has(concept)) {
      throw new Error(
        `Answer evaluation must classify required concept exactly once: ${concept}.`,
      );
    }
  }

  const deterministicallyPassed = missing.size === 0;
  if (evaluation.passed !== deterministicallyPassed) {
    throw new Error(
      "Answer evaluation pass result does not match its missing concepts.",
    );
  }
  if (!evaluation.passed && evaluation.hint === undefined) {
    throw new Error("A failed answer evaluation must include a hint.");
  }

  return evaluation;
}

export function evaluateStructuredAnswer(
  question: SelectionQuestion | OrderingQuestion,
  answerIds: readonly string[],
): AnswerEvaluation {
  const expected =
    question.type === "selection"
      ? question.correctOptionIds
      : question.correctOrder;
  const passed =
    question.type === "selection"
      ? answerIds.length === expected.length &&
        expected.every((optionId) => answerIds.includes(optionId))
      : answerIds.length === expected.length &&
        expected.every((stepId, index) => answerIds[index] === stepId);
  return AnswerEvaluationSchema.parse({
    questionId: question.id,
    passed,
    coveredConcepts: passed ? question.requiredConcepts : [],
    missingConcepts: passed ? [] : question.requiredConcepts,
    feedback: passed
      ? "The selected runtime evidence is correct."
      : question.type === "selection"
        ? "That selection does not match the affected evidence."
        : "That sequence does not match the resolved runtime path.",
    ...(passed
      ? {}
      : {
          hint:
            question.type === "selection"
              ? "Use the Change Map and cited evidence to identify only the directly supported choices."
              : "Start at the entry point, then follow the changed symbol to its side effect.",
        }),
  });
}

export async function evaluateUnderstandingAnswer(
  context: QuestionContextPackage,
  question: FreeTextQuestion,
  answer: string,
  evaluator: AnswerEvaluator,
): Promise<AnswerEvaluation> {
  const normalizedAnswer = answer.trim();
  if (normalizedAnswer.length === 0) {
    throw new Error("An answer is required.");
  }
  if (normalizedAnswer.length > 20_000) {
    throw new Error("Answer exceeds the 20,000 character limit.");
  }
  if (evaluator.id !== context.provider || evaluator.model !== context.model) {
    throw new Error(
      `Context was prepared for ${context.provider}/${context.model}, not ${evaluator.id}/${evaluator.model}.`,
    );
  }

  const evaluation = validateAnswerEvaluation(
    await evaluator.evaluateAnswer(context, question, normalizedAnswer),
    question,
  );
  return AnswerEvaluationSchema.parse({
    ...evaluation,
    feedback: isLightweightCoachingCopy(evaluation.feedback, 24)
      ? evaluation.feedback
      : evaluation.passed
        ? "That covers the main idea."
        : "One important part is still missing. Review the evidence and try again.",
    ...(evaluation.hint === undefined
      ? {}
      : {
          hint: isLightweightCoachingCopy(evaluation.hint, 14)
            ? evaluation.hint
            : "What should be different after this change?",
        }),
  });
}
