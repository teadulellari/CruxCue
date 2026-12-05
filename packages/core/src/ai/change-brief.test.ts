import { describe, expect, it } from "vitest";

import type {
  ChangeThesis,
  QuestionContextPackage,
} from "../domain/schemas";
import { buildChangeBrief } from "./change-brief";
import { buildWorkContext } from "./work-context";

const HASH = `sha256:${"d".repeat(64)}`;
const evidence = {
  file: "src/auth/session.ts",
  symbol: "createSession",
  lineStart: 10,
  lineEnd: 30,
  contentHash: HASH,
};
const context: QuestionContextPackage = {
  version: 1,
  changeId: HASH,
  risk: {
    level: "high",
    reasons: ["Authentication security boundary changed."],
  },
  provider: "fake",
  model: "test-model",
  snippets: [
    {
      kind: "changed_region",
      file: evidence.file,
      symbol: evidence.symbol,
      lineStart: evidence.lineStart,
      lineEnd: evidence.lineEnd,
      content: "export function createSession() { return secureCookie(); }",
      contentHash: HASH,
      redactions: [],
    },
  ],
  excludedFiles: [],
  approximateBytes: 1,
  coverage: { version: 1, complete: true, omissions: [] },
};

function thesis(): ChangeThesis {
  const claim = (summary: string, confidence = 0.9) => ({
    summary,
    evidence: [evidence],
    confidence,
  });
  return {
    version: 1,
    problem: claim("Keep administrator sessions secure."),
    behavior: claim("Administrator sessions now use a secure cookie."),
    runtimeFlow: claim("The login callback creates the protected session."),
    invariant: claim("Only authenticated administrators receive a session."),
    risk: claim("A cookie mismatch could prevent valid administrator access."),
    validation: claim("No directly exercising session test was captured.", 0.5),
    rollback: claim("Revert the session cookie change."),
  };
}

describe("change awareness", () => {
  it("builds a provider-independent, secret-redacted Work Context", () => {
    const workContext = buildWorkContext({
      goal: "Make administrator sign-in safer.",
      sources: [
        {
          type: "pasted_text",
          label: "Requirement",
          content:
            "Preserve the redirect flow. api_key=sk-or-v1-abcdefghijklmnopqrstuvwxyz123456",
        },
      ],
    });

    expect(workContext.goal).toBe("Make administrator sign-in safer.");
    expect(workContext.sources[0]?.content).toContain(
      "[REDACTED:openrouter_api_key]",
    );
    expect(workContext.sources[0]?.redactions).toContainEqual({
      type: "openrouter_api_key",
      count: 1,
    });
  });

  it("uses provided intent in the Change Brief and preserves evidence grounding", () => {
    const workContext = buildWorkContext({
      goal: "Make administrator sign-in safer without changing the redirect flow.",
    });
    const brief = buildChangeBrief(
      { ...context, workContext },
      thesis(),
    );

    expect(brief.goal).toMatchObject({
      origin: "provided",
      summary: "Make administrator sign-in safer without changing the redirect flow.",
    });
    expect(brief.whatChanged.evidence).toEqual([evidence]);
    expect(brief.importantAreas).toContain("Security and access");
    expect(brief.unresolved).toContain(
      "Direct validation coverage could not be confirmed.",
    );
  });

  it("labels a code-derived goal as inferred when Work Context is absent", () => {
    const brief = buildChangeBrief(context, thesis());

    expect(brief.goal).toMatchObject({
      origin: "inferred",
      summary: "Keep administrator sessions secure.",
    });
  });
});
