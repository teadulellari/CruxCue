import { describe, expect, it } from "vitest";
import type OpenAI from "openai";

import type { QuestionContextPackage } from "../domain/schemas";
import {
  OpenRouterProviderError,
  OpenRouterQuestionProvider,
} from "./openrouter-question-provider";

const HASH = `sha256:${"a".repeat(64)}`;

const context: QuestionContextPackage = {
  version: 1,
  changeId: HASH,
  risk: { level: "medium", reasons: ["Behavior changed."] },
  provider: "openrouter",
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

describe("OpenRouterQuestionProvider", () => {
  it("sends ordered same-provider fallbacks while retaining the route identity", async () => {
    let capturedRequest: unknown;
    const client = {
      chat: {
        completions: {
          async create(request: unknown) {
            capturedRequest = request;
            return {
              choices: [{ message: { content: JSON.stringify({ explanation: "Cached." }) } }],
            };
          },
        },
      },
    } as unknown as OpenAI;
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: "primary/model",
      modelIdentity: "cruxcue-route:primary/model,fallback/model",
      fallbackModels: ["fallback/model", "fallback/model", "primary/model"],
      client,
    });
    const routeContext = { ...context, model: provider.model };

    await provider.explainQuestion(routeContext, {
      id: "fallback-question",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior",
      question: "What changes?",
      evidence: [],
      requiredConcepts: ["cached"],
      confidence: 0.9,
    });

    expect(provider.model).toBe("cruxcue-route:primary/model,fallback/model");
    expect(capturedRequest).toEqual(
      expect.objectContaining({
        model: "primary/model",
        models: ["fallback/model"],
      }),
    );
  });

  it.each(["openai/gpt-5.6-terra", "openai/gpt-5.6-luna"])(
    "uses low reasoning effort for %s",
    async (model) => {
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
                      explanation: "The lookup result can be cached.",
                    }),
                  },
                },
              ],
            };
          },
        },
      },
    } as unknown as OpenAI;
    const reasoningContext = {
      ...context,
      model,
    };
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: reasoningContext.model,
      client,
    });

    await provider.explainQuestion(reasoningContext, {
      id: "question-reasoning",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior",
      question: "What changes for callers?",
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
    });

    expect(capturedRequest).toEqual(
      expect.objectContaining({ reasoning_effort: "low" }),
    );
    },
  );

  it("requests a concise evidence-grounded answer for the current question", async () => {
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
                      explanation:
                        "Repeated lookups can reuse the cached result rather than call the repository each time.",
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

    const explanation = await provider.explainQuestion(context, {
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
    });

    expect(explanation).toContain("cached result");
    const request = capturedRequest as {
      messages: readonly { role: string; content: string }[];
      response_format: { json_schema: { schema: { properties: unknown } } };
    };
    const payload = JSON.parse(request.messages[1]!.content) as {
      requiredConcepts: readonly string[];
      evidence: readonly { content: string }[];
    };
    expect(payload.requiredConcepts).toEqual([
      "the lookup result can be cached",
    ]);
    expect(payload.evidence[0]?.content).toContain("@Cacheable");
    expect(request.response_format.json_schema.schema.properties).toEqual(
      expect.objectContaining({ explanation: expect.anything() }),
    );
  });

  it("requests clearer wording without changing the question contract", async () => {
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
                      question: "What should a caller observe after this lookup change?",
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
    const wording = await provider.rephraseQuestion(context, {
      id: "question-1",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "intent",
      question: "What should behave differently after this change?",
      evidence: [
        {
          file: "src/UserService.java",
          symbol: "UserService.getUser",
          lineStart: 10,
          lineEnd: 14,
          contentHash: HASH,
        },
      ],
      requiredConcepts: ["callers observe the changed lookup behavior"],
      confidence: 0.9,
    });

    expect(wording).toBe(
      "What should a caller observe after this lookup change?",
    );
    const request = capturedRequest as {
      messages: readonly { role: string; content: string }[];
      response_format: { json_schema: { schema: { properties: unknown } } };
    };
    const payload = JSON.parse(request.messages[1]!.content) as {
      requiredConcepts: readonly string[];
    };
    expect(payload.requiredConcepts).toEqual([
      "callers observe the changed lookup behavior",
    ]);
    expect(request.response_format.json_schema.schema.properties).toEqual(
      expect.objectContaining({ question: expect.anything() }),
    );
  });

  it("attaches authoritative local evidence to every Change Thesis claim", async () => {
    const generatedClaim = (summary: string, confidence = 0.9) => ({
      summary,
      confidence,
      uncertainty: null,
      evidenceIndexes: [0],
    });
    const client = {
      chat: {
        completions: {
          async create() {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      version: 1,
                      findings: [],
                      problem: generatedClaim("Avoid repeated user lookups."),
                      behavior: generatedClaim("The lookup result is cached."),
                      runtimeFlow: generatedClaim("A caller invokes the cached lookup."),
                      invariant: generatedClaim("User identity remains consistent."),
                      risk: generatedClaim("A stale user may be returned."),
                      validation: generatedClaim("Repeated lookups need coverage."),
                      rollback: generatedClaim("Remove the cache annotation."),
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

    const thesis = await provider.generateChangeThesis(context);

    expect(thesis.behavior.evidence[0]).toEqual({
      file: "src/UserService.java",
      symbol: "UserService.getUser",
      lineStart: 10,
      lineEnd: 14,
      contentHash: HASH,
    });
    expect(thesis.risk.summary).toContain("stale user");
  });

  it("attaches captured evidence without exposing evidence fields to the model", async () => {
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
                      id: "question-1",
                      type: "free_text",
                      blocking: true,
                      critical: false,
                      knowledgeArea: "runtime_behavior",
                      question: "What happens on a repeated lookup?",
                      requiredConcepts: ["cache reuse"],
                      confidence: 0.92,
          evidenceIndexes: [0],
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

    const question = await provider.generateQuestion(context);
    expect(question.evidence).toEqual([
      {
        file: "src/UserService.java",
        symbol: "UserService.getUser",
        lineStart: 10,
        lineEnd: 14,
        contentHash: HASH,
      },
    ]);

    const request = capturedRequest as {
      store: boolean;
      provider: {
        data_collection: string;
        require_parameters: boolean;
        sort: string;
      };
      response_format: {
        json_schema: {
          schema: {
            properties: {
              question: unknown;
            };
          };
        };
      };
    };
    expect(request.response_format.json_schema.schema.properties).not.toHaveProperty(
      "evidenceSnippetIndexes",
    );
    expect(request.response_format.json_schema.schema.properties).not.toHaveProperty(
      "evidence",
    );
    expect(request).toMatchObject({
      store: false,
      provider: {
        data_collection: "deny",
        require_parameters: true,
        sort: "latency",
      },
    });
    expect(request.provider).not.toHaveProperty("zdr");
  });

  it("fails with a bounded timeout even when an injected client hangs", async () => {
    const client = {
      chat: {
        completions: {
          async create() {
            return await new Promise(() => undefined);
          },
        },
      },
    } as unknown as OpenAI;
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: "test-model",
      client,
      timeoutMs: 10,
    });

    await expect(provider.generateQuestion(context)).rejects.toMatchObject({
      name: "OpenRouterProviderError",
      code: "timeout",
    });
  });

  it("cancels an in-flight request without saving a result", async () => {
    const client = {
      chat: {
        completions: {
          async create() {
            return await new Promise(() => undefined);
          },
        },
      },
    } as unknown as OpenAI;
    const controller = new AbortController();
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: "test-model",
      client,
      signal: controller.signal,
    });
    const request = provider.generateQuestion(context);
    controller.abort();

    await expect(request).rejects.toMatchObject({
      name: "OpenRouterProviderError",
      code: "cancelled",
    });
  });

  it.each([402, 429])(
    "translates HTTP %i into an actionable quota or rate-limit failure",
    async (status) => {
    const client = {
      chat: {
        completions: {
          async create() {
            throw Object.assign(new Error(`raw ${status}`), { status });
          },
        },
      },
    } as unknown as OpenAI;
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: "test-model",
      client,
    });

    await expect(provider.generateQuestion(context)).rejects.toMatchObject({
      name: "OpenRouterProviderError",
      code: "quota_or_rate_limit",
    });
    },
  );

  it("turns a data-policy 404 into paid-model migration guidance", async () => {
    const client = {
      chat: {
        completions: {
          async create() {
            throw Object.assign(
              new Error("No endpoints found matching your data policy (Free model training)."),
              { status: 404 },
            );
          },
        },
      },
    } as unknown as OpenAI;
    const provider = new OpenRouterQuestionProvider({
      apiKey: "test-key",
      model: "openrouter/free",
      client,
    });

    await expect(provider.generateQuestion(context)).rejects.toMatchObject({
      name: "OpenRouterProviderError",
      code: "unavailable",
      message: expect.stringContaining("openai/gpt-5.6-terra"),
    });
  });

  it("rejects malformed structured output without returning a question", async () => {
    const client = {
      chat: {
        completions: {
          async create() {
            return {
              choices: [
                {
                  message: {
                    content: JSON.stringify({ question: "missing required fields" }),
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

    await expect(provider.generateQuestion(context)).rejects.toEqual(
      expect.objectContaining<Partial<OpenRouterProviderError>>({
        name: "OpenRouterProviderError",
        code: "malformed_response",
      }),
    );
  });
});
