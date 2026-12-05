import { expect, it } from "vitest";
import { captured, finding, thesis } from "./quality-test-fixtures";
import { buildReviewPlan } from "./review-plan";
import { generateUnderstandingQuestionSet, validateGroundedQuestion, type QuestionProvider } from "./question-provider";
import { critiqueFailures } from "./question-quality";
import { passingCritique } from "./quality-test-fixtures";
import { resolveEvidenceIndexes } from "./evidence";
import type { FreeTextQuestion } from "../domain/schemas";

const analysis = thesis([finding()]);
const plan = buildReviewPlan(captured, analysis, 1);
function question(): FreeTextQuestion {
  return { id: "payment-question", type: "free_text", blocking: true, critical: true, knowledgeArea: "failure_risk",
    question: "If a payment succeeds but its response times out, what prevents a retry from charging twice?",
    evidence: finding().evidence, requiredConcepts: [finding().requiredConcept], confidence: 0.9 };
}
function provider(): QuestionProvider {
  return { id: "fake", model: "test", generateQuestion: async () => question(), critiqueQuestions: async (_c, _p, qs) => passingCritique(qs) };
}
it("retains an answerable scenario longer than 14 words and its actual expected concept", async () => {
  const result = await generateUnderstandingQuestionSet(captured, provider(), analysis, 1, plan);
  expect(result[0]?.question).toBe(question().question);
  expect(result[0]?.requiredConcepts).toEqual(question().requiredConcepts);
});
it("rejects semantic mismatches even when citations and high confidence are valid", async () => {
  let generated = 0; let reviewed = 0;
  const p = provider();
  p.generateQuestion = async () => { generated++; return { ...question(), question: "Why can every customer receive a free payment?" }; };
  p.critiqueQuestions = async (_c, _p, qs) => { reviewed++; const result = passingCritique(qs); result.questions[0]!.supported = false; result.questions[0]!.reason = "The code does not provide free payments."; return result; };
  await expect(generateUnderstandingQuestionSet(captured, p, analysis, 1, plan)).rejects.toThrow("No review was saved");
  expect(generated).toBe(2); expect(reviewed).toBe(2);
});
it("repairs once using critique feedback and reevaluates the repaired question", async () => {
  const p = provider(); let reviews = 0;
  const received: (readonly string[] | undefined)[] = [];
  p.generateQuestion = async (_c, guidance) => { received.push(guidance?.repairFeedback); return question(); };
  p.critiqueQuestions = async (_c, _p, qs) => { const result = passingCritique(qs); if (reviews++ === 0) { result.questions[0]!.distinct = false; result.questions[0]!.reason = "Focus on retry after a lost response."; } return result; };
  await expect(generateUnderstandingQuestionSet(captured, p, analysis, 1, plan)).resolves.toHaveLength(1);
  expect(received[1]?.join(" ")).toContain("lost response"); expect(reviews).toBe(2);
});
it("never silently replaces the provider's evidence with the selected plan", async () => {
  const p = provider(); p.generateQuestion = async () => ({ ...question(), evidence: resolveEvidenceIndexes(captured, [0]) });
  await expect(generateUnderstandingQuestionSet(captured, p, analysis, 1, plan)).rejects.toThrow("outside its selected behavior finding");
});
it("rejects missing critique results, missed important behavior, and overlapping questions", () => {
  expect(critiqueFailures({ ...passingCritique([]) }, [question()])).not.toEqual([]);
  const review = passingCritique([question()]); review.missedCriticalBehavior = true;
  expect(critiqueFailures(review, [question()])).not.toEqual([]);
  review.missedCriticalBehavior = false; review.questions[0]!.distinct = false;
  expect(critiqueFailures(review, [question()])).not.toEqual([]);
});
it("fails closed without a critic and propagates transport failure without spending a repair request", async () => {
  const { critiqueQuestions: _critic, ...p } = provider();
  await expect(generateUnderstandingQuestionSet(captured, p, analysis, 1, plan)).rejects.toThrow("cannot assess");
  let calls = 0; const failed = provider(); failed.generateQuestion = async () => { calls++; throw new Error("Provider offline"); };
  await expect(generateUnderstandingQuestionSet(captured, failed, analysis, 1, plan)).rejects.toThrow("Provider offline"); expect(calls).toBe(1);
});
it("resolves selected evidence and rejects out-of-range, duplicate and negative indexes", () => {
  expect(resolveEvidenceIndexes(captured, [2, 3]).map(e => e.file)).toEqual(["payments.ts", "schema.sql"]);
  for (const indexes of [[-1], [99], [1, 1], []]) expect(() => resolveEvidenceIndexes(captured, indexes)).toThrow();
});

it("accepts one focused input scenario with multiple commas and source member names", () => {
  expect(() => validateGroundedQuestion({ ...question(), question: "Given one old active record, one old archived record, and one recent record, which IDs does store.deleteMany receive?" }, captured)).not.toThrow();
});
it("gives the repair request the offending wording and exact failed constraint", async () => {
  const p = provider(); let calls = 0;
  p.generateQuestion = async (_context, guidance) => {
    if (calls++ === 0) return { ...question(), question: "What happens in payments.ts lines 1–2?" };
    expect(guidance?.repairFeedback?.join(" ")).toContain('matched "payments.ts"');
    expect(guidance?.repairFeedback?.join(" ")).toContain("Rejected wording");
    return question();
  };
  await expect(generateUnderstandingQuestionSet(captured, p, analysis, 1, plan)).resolves.toHaveLength(1);
  expect(calls).toBe(2);
});

it("keeps an accepted question while correcting wording and unsupported meaning in the other", async () => {
  const findings = [finding(), finding({ id: "retention", behaviorKey: "retention", requiredConcept: "Old active records become deletion candidates" })];
  const review = thesis(findings);
  const selected = buildReviewPlan(captured, review, 2);
  const p = provider(); const calls = new Map<string, number>(); let reviews = 0;
  p.generateQuestion = async (_context, guidance) => {
    const id = guidance!.reviewConcept!.finding!.id;
    const count = (calls.get(id) ?? 0) + 1; calls.set(id, count);
    if (id === "retry") return question();
    const wording = count === 1 ? "Which records are selected, and why should reviewers worry?" : count === 2 ? "Which records are permanently deleted?" : "Which records become deletion candidates?";
    if (count === 2) expect(guidance?.repairFeedback?.join(" ")).toContain("Remove the second question");
    if (count === 3) expect(guidance?.repairFeedback?.join(" ")).toContain("Persistence is unknown");
    return { ...question(), id: "retention-question", question: wording, requiredConcepts: [findings[1]!.requiredConcept] };
  };
  p.critiqueQuestions = async (_context, _plan, questions) => {
    const result = passingCritique(questions);
    if (reviews++ === 0) { const rejected = result.questions.find(q => q.questionId === "retention-question")!; rejected.supported = false; rejected.reason = "Persistence is unknown; ask about deletion candidates."; result.coversSelectedFindings = false; }
    return result;
  };
  const result = await generateUnderstandingQuestionSet(captured, p, review, 2, selected);
  expect(calls.get("retry")).toBe(1);
  expect(calls.get("retention")).toBe(3);
  expect(reviews).toBe(2);
  expect(result.find(q => q.id === "retention-question")?.question).toBe("Which records become deletion candidates?");
});
it("stops after one failed wording correction without spending semantic retries", async () => {
  const p = provider(); let calls = 0; let reviews = 0;
  p.generateQuestion = async () => { calls++; return { ...question(), question: "What happens, and why does it happen?" }; };
  p.critiqueQuestions = async (_c, _p, qs) => { reviews++; return passingCritique(qs); };
  await expect(generateUnderstandingQuestionSet(captured, p, analysis, 1, plan)).rejects.toThrow("Remove the second question");
  expect(calls).toBe(2); expect(reviews).toBe(0);
});

it("rejects an answer rubric contradicting current code even when the question itself is supported", () => {
  const review = passingCritique([question()]);
  review.questions[0]!.sourceAnswer = "The removed account filter now lets other accounts' records through.";
  review.questions[0]!.expectedAnswerSupported = false;
  review.questions[0]!.reason = "The expected concept incorrectly says account isolation is preserved.";
  const failures = critiqueFailures(review, [question()]);
  expect(failures.join(" ")).toContain("isolation is preserved");
  expect(failures.join(" ")).toContain("Source-derived answer");
});
