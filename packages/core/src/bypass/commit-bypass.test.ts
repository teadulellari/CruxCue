import { describe, expect, it } from "vitest";

import type { ChangeIdentity } from "../domain/schemas";
import {
  createBypassAuditEvent,
  createCommitBypassAuthorization,
  validateCommitBypassForChange,
  verifyBypassAuditEventSignature,
  verifyCommitBypassSignature,
} from "./commit-bypass";

const identity: ChangeIdentity = {
  version: 1,
  repositoryId: `sha256:${"1".repeat(64)}`,
  repositoryRoot: "/tmp/repository",
  branch: "main",
  baseCommitOid: "2".repeat(40),
  indexTreeOid: "3".repeat(40),
  changeId: `sha256:${"4".repeat(64)}`,
};

describe("commit bypass signatures", () => {
  it("binds authorization to exact change, expiry, and signed audit outcome", () => {
    const key = Buffer.alloc(32, 5);
    const createdAt = new Date("2026-08-20T10:00:00.000Z");
    const authorization = createCommitBypassAuthorization(identity, key, {
      riskLevel: "high",
      reason: "Production repair cannot wait for provider recovery.",
      createdAt,
      authorizationId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
    });

    expect(verifyCommitBypassSignature(authorization, key)).toBe(true);
    expect(
      validateCommitBypassForChange(
        authorization,
        identity,
        key,
        new Date("2026-08-20T10:05:00.000Z"),
      ),
    ).toEqual({ valid: true, reasons: [] });
    expect(
      validateCommitBypassForChange(
        authorization,
        identity,
        key,
        new Date("2026-08-20T10:10:00.000Z"),
      ).reasons,
    ).toContain("bypass_expired");
    expect(
      validateCommitBypassForChange(
        authorization,
        { ...identity, indexTreeOid: "6".repeat(40) },
        key,
        new Date("2026-08-20T10:05:00.000Z"),
      ).reasons,
    ).toContain("bypass_staged_tree_changed");
    expect(
      verifyCommitBypassSignature(
        { ...authorization, reason: "Tampered reason is definitely long enough." },
        key,
      ),
    ).toBe(false);

    const event = createBypassAuditEvent(authorization, key, {
      outcome: "consumed",
      occurredAt: new Date("2026-08-20T10:06:00.000Z"),
      eventId: "cf5eb621-2eb9-4e9e-bf14-68233371e2e1",
    });
    expect(verifyBypassAuditEventSignature(event, key)).toBe(true);
    expect(
      verifyBypassAuditEventSignature(
        { ...event, outcome: "superseded" },
        key,
      ),
    ).toBe(false);
  });
});
