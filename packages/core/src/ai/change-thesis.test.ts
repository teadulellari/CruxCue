import { describe, expect, it } from "vitest";

import type {
  ChangeThesis,
  QuestionContextPackage,
} from "../domain/schemas";
import {
  generateChangeThesis,
  validateGroundedChangeThesis,
} from "./change-thesis";

const HASH = `sha256:${"c".repeat(64)}`;
const context: QuestionContextPackage = {
  version: 1,
  changeId: HASH,
  risk: { level: "high", reasons: ["Authentication behavior changed."] },
  provider: "fake",
  model: "test-model",
  snippets: [
    {
      kind: "changed_region",
      file: "apps/api/auth.py",
      symbol: "require_admin",
      lineStart: 8,
      lineEnd: 53,
      content: "def require_admin(user):\n    return user.is_admin",
      contentHash: HASH,
      redactions: [],
    },
  ],
  excludedFiles: [],
  approximateBytes: 1,
  coverage: { version: 1, complete: true, omissions: [] },
};

const evidence = {
  file: "apps/api/auth.py",
  symbol: "require_admin",
  lineStart: 8,
  lineEnd: 53,
  contentHash: HASH,
};

function thesis(): ChangeThesis {
  const claim = (summary: string) => ({
    summary,
    evidence: [evidence],
    confidence: 0.9,
  });
  return {
    version: 1,
    problem: claim("Protect administrator-only API behavior."),
    behavior: claim("Requests now pass through an administrator check."),
    runtimeFlow: claim("The API resolves the user before checking administrator access."),
    invariant: claim("A non-administrator must never reach the protected operation."),
    risk: claim("An omitted check could permit unauthorized access."),
    validation: claim("Accepted and rejected authorization cases must be tested."),
    rollback: claim("Revert the administrator dependency and protected route wiring."),
  };
}

describe("Change Thesis", () => {
  it("generates and validates all ownership claims against captured evidence", async () => {
    const generated = await generateChangeThesis(context, {
      async generateChangeThesis() {
        return thesis();
      },
    });

    expect(generated.invariant.summary).toContain("non-administrator");
    expect(generated.behavior.evidence).toEqual([evidence]);
  });

  it("rejects a thesis claim outside the exact snapshot", () => {
    const original = thesis();
    const candidate: ChangeThesis = {
      ...original,
      validation: {
        ...original.validation,
        evidence: [
          {
            ...evidence,
            file: "apps/api/tests/not-captured.py",
          },
        ],
      },
    };

    expect(() => validateGroundedChangeThesis(candidate, context)).toThrow(
      "outside the captured context",
    );
  });
});
