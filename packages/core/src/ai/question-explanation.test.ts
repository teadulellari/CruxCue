import { describe, expect, it } from "vitest";

import type {
  ActiveCheckSession,
  FreeTextQuestion,
  QuestionContextPackage,
} from "../domain/schemas";
import {
  explainUnderstandingQuestion,
  recordQuestionExplanation,
} from "./question-explanation";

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
  question: "What changes for callers after this lookup update?",
  evidence: [
    {
      file: "src/UserService.java",
      symbol: "UserService.getUser",
      lineStart: 10,
      lineEnd: 14,
      contentHash: HASH,
    },
  ],
  requiredConcepts: ["the lookup result can be cached"],
  confidence: 0.9,
};

const failedEvaluation = {
  questionId: question.id,
  passed: false,
  coveredConcepts: [],
  missingConcepts: [...question.requiredConcepts],
  feedback: "Explain what changes for repeated lookups.",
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
  questions: [question],
  questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
  createdAt: "2026-08-26T12:00:00.000Z",
  evaluation: {
    evaluatedAt: "2026-08-26T12:01:00.000Z",
    result: failedEvaluation,
  },
  attempts: [
    {
      evaluatedAt: "2026-08-26T12:01:00.000Z",
      result: failedEvaluation,
      hintLevel: 1,
      requiresRestatement: false,
    },
  ],
  drafts: [
    {
      questionId: question.id,
      type: "free_text",
      answer: "I am not sure yet.",
      updatedAt: "2026-08-26T12:01:00.000Z",
    },
  ],
};

describe("question explanations", () => {
  it("requests a grounded explanation from the provider prepared for the context", async () => {
    const explanation = await explainUnderstandingQuestion(
      context,
      question,
      {
        id: "fake",
        model: "test-model",
        async explainQuestion() {
          return "Repeated lookups can reuse the cached result instead of calling the repository each time.";
        },
      },
    );

    expect(explanation).toContain("cached result");
    await expect(
      explainUnderstandingQuestion(context, question, {
        id: "another-provider",
        model: "test-model",
        async explainQuestion() {
          return explanation;
        },
      }),
    ).rejects.toThrow("Context was prepared for fake/test-model");
  });

  it("saves the explanation without passing the question or losing work", () => {
    const explanation =
      "Repeated lookups can reuse the cached result instead of calling the repository each time.";
    const updated = recordQuestionExplanation(
      session,
      explanation,
      "2026-08-26T12:02:00.000Z",
    );

    expect(updated.evaluation).toBeUndefined();
    expect(updated.attempts).toEqual(session.attempts);
    expect(updated.drafts).toEqual(session.drafts);
    expect(updated.questionEvaluations).toBeUndefined();
    expect(updated.questionExplanations).toEqual([
      {
        questionId: question.id,
        explanation,
        revealedAt: "2026-08-26T12:02:00.000Z",
      },
    ]);

    const replaced = recordQuestionExplanation(
      updated,
      "A clearer saved explanation.",
      "2026-08-26T12:03:00.000Z",
    );
    expect(replaced.questionExplanations).toHaveLength(1);
    expect(replaced.questionExplanations?.[0]?.explanation).toBe(
      "A clearer saved explanation.",
    );
  });

  it("replaces a dense revealed answer with a short concept explanation", async () => {
    const explanation = await explainUnderstandingQuestion(
      context,
      question,
      {
        id: "fake",
        model: "test-model",
        async explainQuestion() {
          return "Confirmed runtime behaviors shown in the log include repeated connections, detailed refresh cycles, timings, and warnings, but these entries do not prove the unresolved assumption that universal hunk analysis captured exact staged evidence or resolved callers, dependency graphs, and side effects semantically.";
        },
      },
    );

    expect(explanation).toBe(
      "The main idea is that the lookup result can be cached. Check the cited code, then explain that behavior in your own words.",
    );
  });

  it("does not reveal an answer after the question has passed", () => {
    expect(() =>
      recordQuestionExplanation({
        ...session,
        questionEvaluations: [
          {
            questionId: question.id,
            evaluatedAt: "2026-08-26T12:02:00.000Z",
            result: {
              ...failedEvaluation,
              passed: true,
              coveredConcepts: [...question.requiredConcepts],
              missingConcepts: [],
              feedback: "Complete.",
            },
          },
        ],
      }, "Already understood."),
    ).toThrow("A passed question no longer needs an explanation");
  });
});
