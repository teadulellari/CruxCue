import { describe, expect, it } from "vitest";
import { buildReviewPlan } from "./review-plan";
import { referenceForSnippet } from "./evidence";
import { captured, finding, thesis } from "./quality-test-fixtures";

describe("behavior-first review planning", () => {
  it("chooses a cross-file consequence over keyword-heavy cosmetic code without forcing intent first", () => {
    const cosmetic = finding({ id: "theme", behaviorKey: "theme", knowledgeArea: "intent", requiredConcept: "The button becomes blue", impact: 1, relevance: 1, evidence: [referenceForSnippet(captured.snippets[0]!)] });
    const plan = buildReviewPlan(captured, thesis([cosmetic, finding()]), 1);
    expect(plan.concepts[0]?.knowledgeArea).toBe("failure_risk");
    expect(plan.concepts[0]?.evidence.map(e => e.file)).toEqual(["payments.ts", "payments.ts", "schema.sql"]);
    expect(plan.concepts[0]?.finding?.before).toContain("charge again");
  });
  it.each([
    ["removed authorization", "Untrusted users can now delete records", "failure_risk"],
    ["response compatibility", "Existing clients still receive their expected response field", "runtime_behavior"],
    ["feature purpose", "Customers can cancel an order before fulfillment", "intent"],
  ] as const)("can prioritize %s without category quotas", (_name, requiredConcept, knowledgeArea) => {
    const plan = buildReviewPlan(captured, thesis([finding({ requiredConcept, knowledgeArea })]), 1);
    expect(plan.concepts[0]?.requiredConcept).toBe(requiredConcept);
    expect(plan.concepts[0]?.knowledgeArea).toBe(knowledgeArea);
  });
  it("keeps concept identity when evidence moves but changes it when understanding changes", () => {
    const original = buildReviewPlan(captured, thesis([finding()]), 1);
    const moved = { ...captured, snippets: captured.snippets.map(s => ({ ...s, lineStart: s.lineStart + 10, lineEnd: s.lineEnd + 10, changedLines: s.changedLines?.map(r => ({ start: r.start + 10, end: r.end + 10 })) })) };
    const next = buildReviewPlan(moved, thesis([finding({ evidence: moved.snippets.slice(1).map(referenceForSnippet) })]), 1);
    expect(next.concepts[0]?.id).toBe(original.concepts[0]?.id);
    expect(buildReviewPlan(captured, thesis([finding({ requiredConcept: "Retries must not reuse keys across different purchases" })]), 1).concepts[0]?.id).not.toBe(original.concepts[0]?.id);
  });
  it("rejects missing context, low confidence, and insufficient useful findings instead of padding", () => {
    for (const findings of [[], [finding({ answerability: { status: "needs_context", reason: "Cannot establish the guarantee", blockingUnknowns: ["The transaction boundary is not captured"] } })], [finding({ confidence: 0.4 })], [finding({ impact: 1, relevance: 1 })]]) {
      expect(() => buildReviewPlan(captured, thesis(findings), 1)).toThrow("Only 0 distinct, supported topics");
    }
    expect(() => buildReviewPlan(captured, thesis([finding()]), 2)).toThrow("policy requires 2");
  });
  it("does not silently truncate policy or count duplicate targets", () => {
    expect(() => buildReviewPlan(captured, thesis([finding()]), 4)).toThrow("no quota is silently truncated");
    expect(() => buildReviewPlan(captured, thesis([finding(), finding({ id: "again" })]), 2)).toThrow("Only 1 distinct");
  });
  it("rejects context-only citations and evidence on the wrong revision", () => {
    const changed = captured.snippets[0]!;
    const contextLine = { ...referenceForSnippet(changed), lineStart: 1, lineEnd: 1 };
    expect(() => buildReviewPlan(captured, thesis([finding({ evidence: [contextLine] })]), 1)).toThrow("changed-line evidence");
    expect(() => buildReviewPlan(captured, thesis([finding({ evidence: [{ ...referenceForSnippet(captured.snippets[1]!), revision: "after" }] })]), 1)).toThrow("changed-line evidence");
  });
  it("selects consequential local facts despite unrelated missing context", () => {
    const account = finding({ id: "account", behaviorKey: "account boundary", requiredConcept: "The function includes records from other accounts", unknowns: ["Other callers are not captured"] });
    const retention = finding({ id: "retention", behaviorKey: "retention", requiredConcept: "Old active records are passed to deleteMany", unknowns: ["The store implementation and lifecycle are not captured"] });
    const cosmetic = finding({ id: "color", impact: 1, relevance: 1, unknowns: ["Contrast requirements are not captured"] });
    expect(buildReviewPlan(captured, thesis([cosmetic, account, retention]), 2).concepts.map(c => c.finding?.id)).toEqual(["account", "retention"]);
  });
  it("keeps legacy uncertainty and inconsistent answerability fail-closed", () => {
    const { answerability: _assessment, ...legacy } = finding({ unknowns: ["Deduplication implementation is missing"] });
    expect(() => buildReviewPlan(captured, thesis([legacy]), 1)).toThrow("Missing context");
    expect(() => buildReviewPlan(captured, thesis([finding({ answerability: { status: "supported", reason: "Claimed supported", blockingUnknowns: ["Transaction boundary missing"] } })]), 1)).toThrow("Transaction boundary missing");
  });
  it("does not misreport low confidence as missing unrelated context", () => {
    expect(() => buildReviewPlan(captured, thesis([finding({ confidence: 0.4, unknowns: ["Unrelated caller absent"] })]), 1)).toThrow("insufficient confidence");
    expect(() => buildReviewPlan(captured, thesis([finding({ confidence: 0.4, unknowns: ["Unrelated caller absent"] })]), 1)).not.toThrow("Missing context");
  });

});
