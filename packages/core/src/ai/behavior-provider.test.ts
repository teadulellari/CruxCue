import { expect, it } from "vitest";
import type OpenAI from "openai";
import { OpenRouterQuestionProvider } from "./openrouter-question-provider";
import { CodexQuestionProvider } from "./codex-question-provider";
import { generateChangeThesis } from "./change-thesis";
import { buildReviewPlan } from "./review-plan";
import { generateUnderstandingQuestionSet } from "./question-provider";
import { captured, finding, passingCritique } from "./quality-test-fixtures";
import type { FreeTextQuestion } from "../domain/schemas";

it.each(["openrouter", "codex"] as const)("runs evidence selection and semantic critique through the %s adapter", async providerId => {
  const calls: string[] = [];
  function respond(system: string, payloadString: string) {
    const payload = JSON.parse(payloadString);
    calls.push(system);
    if (system.startsWith("Build the Change Thesis")) {
      const { evidence: _evidence, ...behavior } = finding();
      const claim = { summary: "Retries reuse a payment key.", confidence: 0.9, uncertainty: null, evidenceIndexes: [1, 2, 3] };
      return { version: 1, findings: [{ ...behavior, evidenceIndexes: [1, 2, 3] }], problem: claim, behavior: claim, runtimeFlow: claim, invariant: claim, risk: claim, validation: claim, rollback: claim };
    }
    if (system.startsWith("You generate")) {
      expect(payload.guidance.reviewConcept.finding.behaviorKey).toBe("payment retries");
      expect(payload.context.snippets.map((s: { evidenceIndex: number }) => s.evidenceIndex)).toEqual([1, 2, 3]);
      expect(payload.context.snippets.some((s: { file: string }) => s.file === "theme.ts")).toBe(false);
      expect(payload.guidance).not.toHaveProperty("thesis");
      return { id: "payment", type: "free_text", blocking: true, critical: true, knowledgeArea: "failure_risk", question: "What prevents a timed-out payment retry from charging twice?", requiredConcepts: [finding().requiredConcept], confidence: 0.9, evidenceIndexes: [2, 3] };
    }
    expect(system).toContain("Independently challenge");
    expect(payload.context.snippets).toHaveLength(4);
    return passingCritique(payload.questions as FreeTextQuestion[]);
  }
  const provider = providerId === "openrouter" ? new OpenRouterQuestionProvider({ apiKey: "test", model: "test", client: {
    chat: { completions: { create: async (request: { messages: { content: string }[] }) => ({ choices: [{ message: { content: JSON.stringify(respond(request.messages[0]!.content, request.messages[1]!.content)) } }] }) } },
  } as unknown as OpenAI }) : new CodexQuestionProvider({ model: "test", runner: { run: async request => respond(request.system, request.payload) } });
  const context = { ...captured, provider: providerId };
  const analysis = await generateChangeThesis(context, provider);
  const plan = buildReviewPlan(context, analysis, 1);
  const questions = await generateUnderstandingQuestionSet(context, provider, analysis, 1, plan);
  expect(calls).toHaveLength(3);
  expect(questions[0]?.evidence.map(e => e.file)).toEqual(["payments.ts", "schema.sql"]);
  expect(questions[0]?.evidence.some(e => e.file === "theme.ts")).toBe(false);
  expect(questions[0]?.requiredConcepts).toEqual([finding().requiredConcept]);
});
