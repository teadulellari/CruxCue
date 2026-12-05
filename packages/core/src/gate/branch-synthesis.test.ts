import { describe, expect, it } from "vitest";

import type { OutgoingPushSnapshot } from "../domain/schemas";
import { DEFAULT_ENFORCEMENT_POLICY } from "../receipt/policy";
import {
  createBranchSynthesis,
  validateBranchSynthesis,
} from "./branch-synthesis";

const HASH = `sha256:${"a".repeat(64)}`;

describe("branch synthesis", () => {
  it("binds a structured high-risk synthesis to the exact outgoing set", () => {
    const snapshot: OutgoingPushSnapshot = {
      version: 1,
      repositoryId: HASH,
      remote: "origin",
      updates: [
        {
          localRef: "refs/heads/main",
          localOid: "a".repeat(40),
          remoteRef: "refs/heads/main",
          remoteOid: "b".repeat(40),
          deletion: false,
        },
      ],
      commits: [],
      outgoingCommitSetHash: HASH,
      capturedAt: "2026-08-20T12:00:00.000Z",
    };
    const policy = {
      ...DEFAULT_ENFORCEMENT_POLICY,
      requireBranchSummaryForHighRisk: true,
    };
    const synthesis = createBranchSynthesis(snapshot, policy, Buffer.alloc(32, 4), {
      intent: "Deliver the high-risk migration safely.",
      runtimeBehavior: "The migration changes the persisted schema at startup.",
      failureRisk: "A partial migration could prevent application startup.",
      rollback: "Restore the prior schema and deploy the previous artifact.",
      validation: "Run migration integration tests against a restored snapshot.",
    });

    expect(
      validateBranchSynthesis(synthesis, snapshot, policy, Buffer.alloc(32, 4)),
    ).toEqual({ valid: true, reasons: [] });
    expect(
      validateBranchSynthesis(
        synthesis,
        { ...snapshot, outgoingCommitSetHash: `sha256:${"b".repeat(64)}` },
        policy,
        Buffer.alloc(32, 4),
      ).reasons,
    ).toContain("branch_synthesis_commit_set_changed");
  });
});
