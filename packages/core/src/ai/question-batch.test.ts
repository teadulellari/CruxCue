import { expect, it } from "vitest";
import type OpenAI from "openai";
import { OpenRouterQuestionProvider } from "./openrouter-question-provider";
import { CodexQuestionProvider } from "./codex-question-provider";
import { captured, finding, thesis, passingCritique } from "./quality-test-fixtures";
import { buildReviewPlan } from "./review-plan";
import { generateUnderstandingQuestionSet, type QuestionProvider } from "./question-provider";
import type { FreeTextQuestion } from "../domain/schemas";

const analysis = thesis([finding(), finding({ id: "keys", behaviorKey: "key scope", requiredConcept: "Different purchases must use different keys" })]);
const plan = buildReviewPlan(captured, analysis, 2);
function draft(index: number): FreeTextQuestion {
  const concept = plan.concepts[index]!;
  return { id: `question-${index}`, type: "free_text", blocking: true, critical: true, knowledgeArea: concept.knowledgeArea,
    reviewConceptId: concept.id, question: index === 0 ? "When should two purchases use different keys?" : "What prevents a payment retry from charging twice?",
    requiredConcepts: [concept.requiredConcept], evidence: concept.evidence, confidence: 0.9 };
}

it.each(["codex", "openrouter"] as const)("%s drafts both selected targets in one request and critiques the full set", async id => {
  const calls: string[] = [];
  function respond(system: string, payloadString: string) {
    calls.push(system); const payload = JSON.parse(payloadString);
    if (system.startsWith("You generate a batch")) {
      expect(payload.guidance).toHaveLength(2);
      expect(payload.context.snippets.map((s: { evidenceIndex: number }) => s.evidenceIndex)).toEqual([1, 2, 3]);
      return { questions: [1, 0].map(i => { const { evidence: _e, ...q } = draft(i); return { ...q, evidenceIndexes: [1, 2, 3] }; }) };
    }
    expect(system).toContain("Independently challenge");
    expect(payload.context.snippets).toHaveLength(4);
    expect(payload.questions).toHaveLength(2);
    return passingCritique(payload.questions);
  }
  const p = id === "codex" ? new CodexQuestionProvider({ model: "test", runner: { run: async request => respond(request.system, request.payload) } }) :
    new OpenRouterQuestionProvider({ apiKey: "test", model: "test", client: { chat: { completions: { create: async (request: any) => ({ choices: [{ message: { content: JSON.stringify(respond(request.messages[0].content, request.messages[1].content)) } }] }) } } } as unknown as OpenAI });
  const result = await generateUnderstandingQuestionSet({ ...captured, provider: id }, p, analysis, 2, plan);
  expect(result.map(q => q.reviewConceptId)).toEqual(plan.concepts.map(c => c.id));
  expect(calls).toHaveLength(2); // Analysis is separate: three requests for the full cold path.
});
it("rejects missing or duplicate targets instead of silently attaching a batch by position", async () => {
  let calls = 0; let reviews = 0;
  const provider: QuestionProvider = { id: "fake", model: "test", generateQuestion: async () => draft(0),
    generateQuestions: async () => { calls++; return [draft(0), draft(0)]; },
    critiqueQuestions: async (_c, _p, qs) => { reviews++; return passingCritique(qs); } };
  await expect(generateUnderstandingQuestionSet(captured, provider, analysis, 2, plan)).rejects.toThrow("each selected target exactly once");
  expect(calls).toBe(2); expect(reviews).toBe(0);
});
it("does not skip evidence validation or the critic for a batch", async () => {
  let calls = 0;
  const provider: QuestionProvider = { id: "fake", model: "test", generateQuestion: async () => draft(0),
    generateQuestions: async () => { calls++; return [draft(0), draft(1)]; },
    critiqueQuestions: async (_c, _p, qs) => ({ ...passingCritique(qs), missedCriticalBehavior: true, reason: "A critical behavior was missed." }) };
  await expect(generateUnderstandingQuestionSet(captured, provider, analysis, 2, plan)).rejects.toThrow("No review was saved");
  expect(calls).toBe(2);
});
