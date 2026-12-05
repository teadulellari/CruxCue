import { expect, it } from "vitest";
import type OpenAI from "openai";
import { OpenRouterQuestionProvider } from "./openrouter-question-provider";
import { CodexQuestionProvider } from "./codex-question-provider";
import { captured, finding } from "./quality-test-fixtures";

const context = { ...captured, snippets: Array.from({ length: 154 }, (_, i) => ({ ...captured.snippets[2]!, file: `file-${i}.ts`, lineStart: 160, lineEnd: 160 })) };
function question(indexes: number[]) {
  return { id: "test", type: "free_text", blocking: true, critical: false, knowledgeArea: "runtime_behavior", question: "What changes when this request is retried?", requiredConcepts: ["Retries reuse the payment key"], confidence: 0.9, evidenceIndexes: indexes };
}
function thesis(indexes: number[]) {
  const { evidence: _evidence, ...behavior } = finding();
  const claim = { summary: "Retries reuse a key.", confidence: 0.9, uncertainty: null, evidenceIndexes: indexes };
  return { version: 1, findings: [{ ...behavior, evidenceIndexes: indexes }], problem: claim, behavior: claim, runtimeFlow: claim, invariant: claim, risk: claim, validation: claim, rollback: claim };
}
function adapter(id: "codex" | "openrouter", respond: (payload: any, schema: any) => unknown) {
  if (id === "codex") return new CodexQuestionProvider({ model: "test", runner: { run: async request => respond(JSON.parse(request.payload), request.jsonSchema) } });
  return new OpenRouterQuestionProvider({ apiKey: "test", model: "test", client: {
    chat: { completions: { create: async (request: any) => ({ choices: [{ message: { content: JSON.stringify(respond(JSON.parse(request.messages[1].content), request.response_format.json_schema.schema)) } }] }) } },
  } as unknown as OpenAI });
}

for (const id of ["codex", "openrouter"] as const) {
  it.each(["question", "thesis"] as const)(`${id}: labels 154 snippets and repairs one invalid %s reference without remapping`, async kind => {
    let calls = 0;
    const provider = adapter(id, (payload, schema) => {
      calls++;
      expect(payload.context.snippets.map((s: any) => s.evidenceIndex)).toEqual(Array.from({ length: 154 }, (_, i) => i));
      expect(JSON.stringify(schema)).toContain('"maximum":153');
      if (calls === 2) expect(payload.schemaRepair).toContain("evidenceIndexes");
      return (kind === "question" ? question : thesis)([calls === 1 ? 160 : 153]);
    });
    const result = kind === "question" ? await provider.generateQuestion(context) : (await provider.generateChangeThesis(context)).behavior;
    expect(result.evidence[0]?.file).toBe("file-153.ts");
    expect(result.evidence[0]?.lineStart).toBe(160);
    expect(calls).toBe(2);
    expect(context.snippets[0]).not.toHaveProperty("evidenceIndex");
  });

  it.each([[160], [-1], [1.5], [2, 2]])(`${id}: stops after one correction for invalid indexes %j`, async (...indexes) => {
    let calls = 0;
    const provider = adapter(id, () => { calls++; return question(indexes); });
    await expect(provider.generateQuestion(context)).rejects.toThrow("invalid Understanding Check");
    expect(calls).toBe(2);
  });

  it(`${id}: never retries authentication failures as evidence repairs`, async () => {
    let calls = 0;
    const provider = adapter(id, () => { calls++; throw Object.assign(new Error("Authentication failed"), { status: 401 }); });
    await expect(provider.generateQuestion(context)).rejects.toThrow();
    expect(calls).toBe(1);
  });
}
