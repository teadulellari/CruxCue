import { describe, expect, it } from "vitest";
import type OpenAI from "openai";

import type {
  ActiveCheckSession,
  FreeTextQuestion,
  OrderingQuestion,
  QuestionContextPackage,
  SelectionQuestion,
} from "../domain/schemas";
import {
  continueToNextQuestion,
  evaluateStructuredAnswer,
  evaluateUnderstandingAnswer,
  recordAnswerAttempt,
  saveQuestionDraft,
  selectCheckQuestion,
  type AnswerEvaluator,
} from "./answer-evaluator";
import { OpenRouterQuestionProvider } from "./openrouter-question-provider";

const HASH = `sha256:${"a".repeat(64)}`;

const context: QuestionContextPackage = {
  version: 1,
  changeId: HASH,
  risk: { level: "medium", reasons: ["Behavior changed."] },
  provider: "fake",
  model: "test-model",
  snippets: [
    {
      kind: "changed_symbol",
      file: "src/UserService.java",
      symbol: "UserService.getUser",
      lineStart: 10,
      lineEnd: 14,
      content: '@Cacheable("users")',
      contentHash: HASH,
      redactions: [],
    },
  ],
  excludedFiles: [],
  approximateBytes: 1,
  coverage: { version: 1, complete: true, omissions: [] },
};

const question: FreeTextQuestion = {
  id: "question-1",
  type: "free_text",
  blocking: true,
  critical: false,
  knowledgeArea: "runtime_behavior",
  question: "What happens on repeated lookup?",
  evidence: [
    {
      file: "src/UserService.java",
      symbol: "UserService.getUser",
      lineStart: 10,
      lineEnd: 14,
      contentHash: HASH,
    },
  ],
  requiredConcepts: ["result is cached", "repository call can be skipped"],
};

describe("evaluateUnderstandingAnswer", () => {
  it("checks selection answers locally without a provider", () => {
    const selection: SelectionQuestion = {
      id: "selection-1",
      type: "selection",
      interaction: "relevant_test_selection",
      blocking: true,
      critical: false,
      knowledgeArea: "validation",
      question: "Which test covers the change?",
      evidence: question.evidence,
      requiredConcepts: ["identify the evidence-linked validation path"],
      options: [
        { id: "test-1", label: "UserServiceTest" },
        { id: "test-none", label: "None" },
      ],
      correctOptionIds: ["test-1"],
      multiple: false,
    };

    expect(evaluateStructuredAnswer(selection, ["test-1"]).passed).toBe(true);
    expect(evaluateStructuredAnswer(selection, ["test-none"])).toMatchObject({
      passed: false,
      missingConcepts: selection.requiredConcepts,
    });
  });

  it("checks exact runtime ordering locally", () => {
    const ordering: OrderingQuestion = {
      id: "ordering-1",
      type: "ordering",
      interaction: "runtime_step_ordering",
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior",
      question: "Order the runtime path.",
      evidence: question.evidence,
      requiredConcepts: ["trace the resolved runtime path in order"],
      steps: [
        { id: "changed", label: "Changed method" },
        { id: "effect", label: "Cache write" },
        { id: "entry", label: "Controller" },
      ],
      correctOrder: ["entry", "changed", "effect"],
    };

    expect(
      evaluateStructuredAnswer(ordering, ["entry", "changed", "effect"])
        .passed,
    ).toBe(true);
    expect(
      evaluateStructuredAnswer(ordering, ["changed", "entry", "effect"])
        .passed,
    ).toBe(false);
  });

  it("advances through a question set and completes only after every blocking pass", () => {
    const secondQuestion: FreeTextQuestion = {
      ...question,
      id: "question-2",
      knowledgeArea: "validation",
      question: "How will you validate it?",
    };
    const session: ActiveCheckSession = {
      version: 1,
      identity: {
        version: 1,
        repositoryId: HASH,
        repositoryRoot: "/repo",
        branch: "main",
        baseCommitOid: "a".repeat(40),
        indexTreeOid: "b".repeat(40),
        changeId: HASH,
      },
      context,
      question,
      questions: [question, secondQuestion],
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };
    const pass = (questionId: string) => ({
      questionId,
      passed: true,
      coveredConcepts: [...question.requiredConcepts],
      missingConcepts: [],
      feedback: "Complete.",
    });

    const withDraft = saveQuestionDraft(session, {
      questionId: question.id,
      type: "free_text",
      answer: "A saved explanation in progress.",
      updatedAt: "2026-08-20T12:00:30.000Z",
    });
    expect(withDraft.drafts).toEqual([
      expect.objectContaining({
        questionId: question.id,
        answer: "A saved explanation in progress.",
      }),
    ]);
    expect(() => selectCheckQuestion(session, secondQuestion.id)).toThrow(
      "cannot be opened early",
    );

    const first = recordAnswerAttempt(
      withDraft,
      pass(question.id),
      "2026-08-20T12:01:00.000Z",
      {
        submission: {
          type: "free_text",
          answer: "Repeated lookups reuse the cached result.",
        },
      },
    );
    expect(first).toMatchObject({
      completed: false,
      advancedToNextQuestion: true,
    });
    expect(first.session.question.id).toBe(secondQuestion.id);
    expect(first.session.questionEvaluations?.[0]?.submission).toEqual({
      type: "free_text",
      answer: "Repeated lookups reuse the cached result.",
    });
    expect(selectCheckQuestion(first.session, question.id)).toMatchObject({
      question: { id: question.id },
      evaluation: { result: { passed: true } },
      drafts: withDraft.drafts,
    });
    const firstFailureOnSecond = recordAnswerAttempt(first.session, {
      questionId: secondQuestion.id,
      passed: false,
      coveredConcepts: ["result is cached"],
      missingConcepts: ["repository call can be skipped"],
      feedback: "Incomplete.",
      hint: "Review the validation path.",
    });
    expect(firstFailureOnSecond.hintLevel).toBe(1);
    const second = recordAnswerAttempt(
      firstFailureOnSecond.session,
      pass(secondQuestion.id),
    );
    expect(second).toMatchObject({
      completed: true,
      advancedToNextQuestion: false,
    });
    expect(second.session.questionEvaluations).toHaveLength(2);
  });

  it("persists passed feedback until the user explicitly continues", () => {
    const secondQuestion: FreeTextQuestion = {
      ...question,
      id: "question-2",
      knowledgeArea: "validation",
      question: "How will you validate it?",
    };
    const session: ActiveCheckSession = {
      version: 1,
      identity: {
        version: 1,
        repositoryId: HASH,
        repositoryRoot: "/repo",
        branch: "main",
        baseCommitOid: "a".repeat(40),
        indexTreeOid: "b".repeat(40),
        changeId: HASH,
      },
      context,
      question,
      questions: [question, secondQuestion],
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };
    const first = recordAnswerAttempt(
      session,
      {
        questionId: question.id,
        passed: true,
        coveredConcepts: [...question.requiredConcepts],
        missingConcepts: [],
        feedback: "Complete.",
      },
      "2026-08-20T12:01:00.000Z",
      { advanceOnPass: false },
    );

    expect(first).toMatchObject({
      completed: false,
      advancedToNextQuestion: false,
      nextQuestionAvailable: true,
    });
    expect(first.session.question.id).toBe(question.id);
    expect(first.session.evaluation?.result.feedback).toBe("Complete.");

    const continued = continueToNextQuestion(first.session);
    expect(continued.question.id).toBe(secondQuestion.id);
    expect(continued.evaluation).toBeUndefined();
    expect(continued.questionEvaluations).toHaveLength(1);
  });

  it("never completes a check containing only a coaching question", () => {
    const coachingQuestion: FreeTextQuestion = {
      ...question,
      blocking: false,
    };
    const session: ActiveCheckSession = {
      version: 1,
      identity: {
        version: 1,
        repositoryId: HASH,
        repositoryRoot: "/repo",
        branch: "main",
        baseCommitOid: "a".repeat(40),
        indexTreeOid: "b".repeat(40),
        changeId: HASH,
      },
      context,
      question: coachingQuestion,
      questions: [coachingQuestion],
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };

    const recorded = recordAnswerAttempt(session, {
      questionId: coachingQuestion.id,
      passed: true,
      coveredConcepts: [...coachingQuestion.requiredConcepts],
      missingConcepts: [],
      feedback: "Complete coaching response.",
    });

    expect(recorded.completed).toBe(false);
    expect(recorded.nextQuestionAvailable).toBe(false);
  });

  it("lets an unanswered coaching question be skipped for the first required question", () => {
    const coachingQuestion: FreeTextQuestion = {
      ...question,
      id: "coaching-question",
      blocking: false,
    };
    const requiredQuestion: FreeTextQuestion = {
      ...question,
      id: "required-question",
      knowledgeArea: "validation",
    };
    const session: ActiveCheckSession = {
      version: 1,
      identity: {
        version: 1,
        repositoryId: HASH,
        repositoryRoot: "/repo",
        branch: "main",
        baseCommitOid: "a".repeat(40),
        indexTreeOid: "b".repeat(40),
        changeId: HASH,
      },
      context,
      question: coachingQuestion,
      questions: [coachingQuestion, requiredQuestion],
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };

    const continued = continueToNextQuestion(session);

    expect(continued.question.id).toBe(requiredQuestion.id);
    expect(continued.evaluation).toBeUndefined();
  });

  it("records attempts and advances through bounded hint levels", () => {
    const session: ActiveCheckSession = {
      version: 1,
      identity: {
        version: 1,
        repositoryId: HASH,
        repositoryRoot: "/repo",
        branch: "main",
        baseCommitOid: "a".repeat(40),
        indexTreeOid: "b".repeat(40),
        changeId: HASH,
      },
      context,
      question,
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };
    const failed = {
      questionId: question.id,
      passed: false,
      coveredConcepts: ["result is cached"],
      missingConcepts: ["repository call can be skipped"],
      feedback: "Incomplete.",
      hint: "Think about a cache hit.",
    };

    const first = recordAnswerAttempt(
      session,
      failed,
      "2026-08-20T12:01:00.000Z",
    );
    expect(first).toMatchObject({ hintLevel: 1, requiresRestatement: false });
    const second = recordAnswerAttempt(
      first.session,
      failed,
      "2026-08-20T12:02:00.000Z",
    );
    expect(second).toMatchObject({ hintLevel: 2, requiresRestatement: false });
    expect(second.evaluation.hint).toBe(
      "Open the cited evidence and focus on the changed behavior.",
    );
    const third = recordAnswerAttempt(
      second.session,
      failed,
      "2026-08-20T12:03:00.000Z",
    );
    expect(third).toMatchObject({ hintLevel: 3, requiresRestatement: true });
    expect(third.evaluation.hint).toContain("restate");
    expect(third.session.attempts).toHaveLength(3);
  });

  it("accepts a complete, deterministically partitioned evaluation", async () => {
    const evaluator: AnswerEvaluator = {
      id: "fake",
      model: "test-model",
      async evaluateAnswer() {
        return {
          questionId: "question-1",
          passed: true,
          coveredConcepts: [
            "result is cached",
            "repository call can be skipped",
          ],
          missingConcepts: [],
          feedback: "The answer explains both effects.",
        };
      },
    };

    await expect(
      evaluateUnderstandingAnswer(context, question, "It reuses the cache.", evaluator),
    ).resolves.toMatchObject({ passed: true });
  });

  it("replaces dense evaluation coaching with lightweight feedback", async () => {
    const evaluation = await evaluateUnderstandingAnswer(
      context,
      question,
      "It caches the result.",
      {
        id: "fake",
        model: "test-model",
        async evaluateAnswer() {
          return {
            questionId: question.id,
            passed: false,
            coveredConcepts: ["result is cached"],
            missingConcepts: ["repository call can be skipped"],
            feedback:
              "The response must separate the confirmed behavior from the unresolved assumption produced by universal hunk analysis and discuss the semantic runtime graph in detail.",
            hint:
              "Trace the lexical caller and semantically resolved dependency path before answering again.",
          };
        },
      },
    );

    expect(evaluation.feedback).toBe(
      "One important part is still missing. Review the evidence and try again.",
    );
    expect(evaluation.hint).toBe(
      "What should be different after this change?",
    );
  });

  it("rejects a pass that leaves a required concept missing", async () => {
    const evaluator: AnswerEvaluator = {
      id: "fake",
      model: "test-model",
      async evaluateAnswer() {
        return {
          questionId: "question-1",
          passed: true,
          coveredConcepts: ["result is cached"],
          missingConcepts: ["repository call can be skipped"],
          feedback: "Incomplete.",
          hint: "Describe the repository interaction.",
        };
      },
    };

    await expect(
      evaluateUnderstandingAnswer(context, question, "It caches.", evaluator),
    ).rejects.toThrow("pass result does not match");
  });

  it("asks OpenRouter for private structured evaluation with cited evidence only", async () => {
    let capturedRequest: unknown;
    const client = {
      chat: {
        completions: {
          async create(request: unknown) {
            capturedRequest = request;
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      questionId: "question-1",
                      passed: false,
                      coveredConcepts: ["result is cached"],
                      missingConcepts: ["repository call can be skipped"],
                      feedback: "Explain the repository interaction.",
                      hint: "Consider what happens on a cache hit.",
                    }),
                  },
                },
              ],
            };
          },
        },
      },
    } as unknown as OpenAI;
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: "test-model",
      client,
    });

    const evaluation = await provider.evaluateAnswer(
      context,
      question,
      "The result is cached.",
    );

    expect(evaluation.passed).toBe(false);
    expect(capturedRequest).toMatchObject({
      model: "test-model",
      store: false,
      response_format: { type: "json_schema" },
      provider: { data_collection: "deny", require_parameters: true },
    });
    const request = capturedRequest as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(JSON.parse(request.messages[1]!.content)).toMatchObject({
      answer: "The result is cached.",
      evidence: [{ file: "src/UserService.java" }],
    });
  });
});
