import { describe, expect, it } from "vitest";

import {
  FreeTextQuestionSchema,
  OrderingQuestionSchema,
  SelectionQuestionSchema,
  VerificationReceiptSchema,
} from "./schemas";

const digest = `sha256:${"a".repeat(64)}`;
const gitOid = "b".repeat(40);

describe("domain schemas", () => {
  it("accepts the first supported repository-grounded question shape", () => {
    const question = FreeTextQuestionSchema.parse({
      id: "q-1",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "failure_risk",
      question: "What stale-data behavior can this cache change introduce?",
      evidence: [
        {
          file: "src/main/java/example/UserService.java",
          symbol: "getUser",
          lineStart: 12,
          lineEnd: 18,
          contentHash: digest,
        },
      ],
      requiredConcepts: ["later reads can return the cached old value"],
    });

    expect(question.type).toBe("free_text");
  });

  it("rejects an evidence range that ends before it starts", () => {
    const result = FreeTextQuestionSchema.safeParse({
      id: "q-1",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior",
      question: "What happens?",
      evidence: [
        {
          file: "UserService.java",
          lineStart: 20,
          lineEnd: 10,
          contentHash: digest,
        },
      ],
      requiredConcepts: ["cache lookup happens first"],
    });

    expect(result.success).toBe(false);
  });

  it("rejects structured answer keys that reference missing choices", () => {
    const common = {
      blocking: true,
      critical: false,
      evidence: [
        {
          file: "UserService.java",
          lineStart: 10,
          lineEnd: 20,
          contentHash: digest,
        },
      ],
      requiredConcepts: ["trace the path"],
    };
    expect(
      SelectionQuestionSchema.safeParse({
        ...common,
        id: "selection-1",
        type: "selection",
        interaction: "relevant_test_selection",
        knowledgeArea: "validation",
        question: "Which test?",
        options: [
          { id: "one", label: "One" },
          { id: "two", label: "Two" },
        ],
        correctOptionIds: ["missing"],
        multiple: false,
      }).success,
    ).toBe(false);
    expect(
      OrderingQuestionSchema.safeParse({
        ...common,
        id: "ordering-1",
        type: "ordering",
        interaction: "runtime_step_ordering",
        knowledgeArea: "runtime_behavior",
        question: "What order?",
        steps: [
          { id: "one", label: "One" },
          { id: "two", label: "Two" },
          { id: "three", label: "Three" },
        ],
        correctOrder: ["one", "two", "missing"],
      }).success,
    ).toBe(false);
  });

  it("rejects a receipt claiming more passes than blocking questions", () => {
    const result = VerificationReceiptSchema.safeParse({
      version: 1,
      repositoryId: digest,
      branch: "main",
      baseCommitOid: gitOid,
      indexTreeOid: gitOid,
      changeId: digest,
      policyHash: digest,
      riskLevel: "medium",
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      blockingQuestions: 1,
      passedQuestions: 2,
      criticalQuestionsPassed: true,
      createdAt: "2026-08-20T10:00:00+02:00",
      toolVersion: "0.0.0",
      signature: `hmac-sha256:${"c".repeat(64)}`,
    });

    expect(result.success).toBe(false);
  });
});
