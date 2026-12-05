import { describe, expect, it } from "vitest";

import type { QuestionContextPackage } from "../domain/schemas";
import {
  buildCodexExecArguments,
  CodexQuestionProvider,
  type CodexRunner,
  type CodexStructuredRequest,
} from "./codex-question-provider";

const HASH = `sha256:${"a".repeat(64)}`;

const context: QuestionContextPackage = {
  version: 1,
  changeId: `sha256:${"b".repeat(64)}`,
  provider: "codex",
  model: "default",
  risk: { level: "medium", reasons: ["Application behavior changed."] },
  changedFiles: ["src/UserService.java"],
  snippets: [
    {
      kind: "changed_symbol",
      file: "src/UserService.java",
      symbol: "UserService.getUser",
      language: "java",
      lineStart: 10,
      lineEnd: 14,
      content: "return repository.findById(id);",
      contentHash: HASH,
      redactions: [],
    },
  ],
  excludedFiles: [],
  approximateBytes: 64,
  coverage: { version: 1, complete: true, omissions: [] },
};

describe("CodexQuestionProvider", () => {
  it("places the global approval policy before the exec subcommand", () => {
    const args = buildCodexExecArguments(
      "/tmp/response.schema.json",
      "/tmp/response.json",
      "default",
    );

    expect(args.slice(0, 3)).toEqual([
      "--ask-for-approval",
      "never",
      "exec",
    ]);
    expect(args.indexOf("--ask-for-approval")).toBeLessThan(
      args.indexOf("exec"),
    );
  });

  it("uses Codex as a structured transport while preserving grounded evidence", async () => {
    let captured: CodexStructuredRequest | undefined;
    const runner: CodexRunner = {
      async run(request) {
        captured = request;
        return {
          id: "question-1",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "runtime_behavior",
          question: "How does the user lookup work now?",
          requiredConcepts: ["the repository performs the user lookup"],
          confidence: 0.9,
          evidenceIndexes: [0],
        };
      },
    };
    const provider = new CodexQuestionProvider({ runner });

    const question = await provider.generateQuestion(context);

    expect(provider.id).toBe("codex");
    expect(provider.model).toBe("default");
    expect(captured?.system).toContain("change-awareness question");
    expect(captured?.payload).toContain(context.changeId);
    expect(captured?.jsonSchema).toEqual(expect.objectContaining({ type: "object" }));
    expect(question.evidence).toEqual([
      expect.objectContaining({
        file: "src/UserService.java",
        contentHash: HASH,
      }),
    ]);
  });

  it("normalizes malformed Codex results without saving them", async () => {
    const provider = new CodexQuestionProvider({
      runner: {
        async run() {
          return { question: "missing required fields" };
        },
      },
    });

    await expect(provider.generateQuestion(context)).rejects.toMatchObject({
      name: "CodexProviderError",
      code: "malformed_response",
    });
  });
});
