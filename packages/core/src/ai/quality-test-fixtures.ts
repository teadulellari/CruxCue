// Deterministic fixtures for pipeline tests; not a model-quality benchmark result.
import type { BehaviorFinding, ChangeThesis, QuestionContextPackage } from "../domain/schemas";
import { referenceForSnippet } from "./evidence";
import type { QuestionSetCritique } from "./question-quality";
import type { FreeTextQuestion } from "../domain/schemas";

export function fixtureThesis(context: QuestionContextPackage): ChangeThesis {
  const snippet = context.snippets.find(s => !s.contextOnly && s.kind.startsWith("changed_"))!;
  const evidence = [referenceForSnippet(snippet)];
  const claim = { summary: "Selected behavior changes the result for callers.", evidence, confidence: 0.9 };
  const areas = ["intent", context.risk.level === "high" ? "failure_risk" : "validation", context.risk.level === "high" ? "validation" : "failure_risk"] as const;
  const findings: BehaviorFinding[] = areas.map((knowledgeArea, index) => ({
    id: `finding-${index}`, behaviorKey: "selected behavior", knowledgeArea,
    summary: `${knowledgeArea} of the selected behavior`, before: "The previous implementation ran.", after: "The candidate implementation runs.",
    consequence: "Callers observe a different result.", requiredConcept: `understanding of ${knowledgeArea}`,
    impact: 5 - index, relevance: 5, confidence: 0.9, evidence, unknowns: [], answerability: { status: "supported", reason: "Captured before and after support the scoped target.", blockingUnknowns: [] },
  }));
  return { version: 1, findings, problem: claim, behavior: claim, runtimeFlow: claim, invariant: claim, risk: claim, validation: claim, rollback: claim };
}

export function passingCritique(questions: readonly FreeTextQuestion[]): QuestionSetCritique {
  return { questions: questions.map(q => ({ questionId: q.id, sourceAnswer: q.requiredConcepts.join(" "), expectedAnswerSupported: true, supported: true, important: true, answerable: true, alignedWithFinding: true, distinct: true, reason: "Fixture approval." })), coversSelectedFindings: true, missedCriticalBehavior: false, reason: "Fixture approval." };
}

const hash = (letter: string) => `sha256:${letter.repeat(64)}`;
export const captured: QuestionContextPackage = {
  version: 1, changeId: hash("a"), provider: "fake", model: "test",
  risk: { level: "medium", reasons: ["Source changed."] }, coverage: { version: 1, complete: true, omissions: [] },
  snippets: [
    { kind: "changed_region", file: "theme.ts", lineStart: 1, lineEnd: 2, content: "// auth token delete cache\nexport const color = 'blue';", contentHash: hash("b"), changedLines: [{ start: 2, end: 2 }], redactions: [] },
    { kind: "changed_region", file: "payments.ts", lineStart: 1, lineEnd: 1, content: "return charge(amount);", revision: "before", contentHash: hash("c"), changedLines: [{ start: 1, end: 1 }], redactions: [] },
    { kind: "changed_region", file: "payments.ts", lineStart: 1, lineEnd: 1, content: "return chargeOnce(key, amount);", contentHash: hash("d"), changedLines: [{ start: 1, end: 1 }], redactions: [] },
    { kind: "changed_region", file: "schema.sql", lineStart: 1, lineEnd: 1, content: "CREATE UNIQUE INDEX payment_key ON payments(key);", contentHash: hash("e"), changedLines: [{ start: 1, end: 1 }], redactions: [] },
  ], excludedFiles: [], approximateBytes: 500,
};
export function finding(overrides: Partial<BehaviorFinding> = {}): BehaviorFinding {
  return { id: "retry", behaviorKey: "payment retries", knowledgeArea: "failure_risk", summary: "Retries use a unique payment key.",
    before: "A repeated call could charge again.", after: "Repeated keys are deduplicated.", consequence: "A timeout retry must not charge twice.",
    requiredConcept: "Retries reuse the payment key to avoid duplicate charges",
    impact: 5, relevance: 5, confidence: 0.9, evidence: captured.snippets.slice(1).map(referenceForSnippet), unknowns: [], answerability: { status: "supported", reason: "Captured before and after support the scoped target.", blockingUnknowns: [] }, ...overrides };
}
export function thesis(findings: BehaviorFinding[]) { return { ...fixtureThesis(captured), findings }; }

