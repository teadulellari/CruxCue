import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import {
  PolicySkipEventPayloadSchema,
  PolicySkipEventSchema,
  type ChangeIdentity,
  type PolicySkipEvent,
  type PolicySkipEventPayload,
  type RiskAssessment,
} from "../domain/schemas";

const SIGNATURE_PREFIX = "cruxcue-policy-skip-event-v1";

function canonicalPayload(payload: PolicySkipEventPayload): string {
  const event = PolicySkipEventPayloadSchema.parse(payload);
  return JSON.stringify({
    version: event.version,
    eventId: event.eventId,
    repositoryId: event.repositoryId,
    branch: event.branch,
    baseCommitOid: event.baseCommitOid,
    indexTreeOid: event.indexTreeOid,
    changeId: event.changeId,
    policyHash: event.policyHash,
    riskLevel: event.riskLevel,
    reasonCodes: event.reasonCodes,
    reasons: event.reasons,
    operation: event.operation,
    occurredAt: event.occurredAt,
  });
}

function payloadOf(event: PolicySkipEvent): PolicySkipEventPayload {
  const { signature: _signature, ...payload } = event;
  return PolicySkipEventPayloadSchema.parse(payload);
}

export function signPolicySkipEvent(
  payload: PolicySkipEventPayload,
  signingKey: Uint8Array,
): `hmac-sha256:${string}` {
  return `hmac-sha256:${createHmac("sha256", signingKey)
    .update(SIGNATURE_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(canonicalPayload(payload), "utf8")
    .digest("hex")}`;
}

export function createPolicySkipEvent(
  identity: ChangeIdentity,
  policyHash: string,
  risk: RiskAssessment,
  signingKey: Uint8Array,
  occurredAt = new Date(),
): PolicySkipEvent {
  if (risk.level !== "low") {
    throw new Error("Only low-risk changes can be skipped by policy.");
  }
  const payload = PolicySkipEventPayloadSchema.parse({
    version: 1,
    eventId: randomUUID(),
    repositoryId: identity.repositoryId,
    branch: identity.branch,
    baseCommitOid: identity.baseCommitOid,
    indexTreeOid: identity.indexTreeOid,
    changeId: identity.changeId,
    policyHash,
    riskLevel: "low",
    reasonCodes: risk.reasonCodes ?? ["unsupported_source"],
    reasons: risk.reasons,
    operation: "commit",
    occurredAt: occurredAt.toISOString(),
  });
  return PolicySkipEventSchema.parse({
    ...payload,
    signature: signPolicySkipEvent(payload, signingKey),
  });
}

export function verifyPolicySkipEventSignature(
  event: PolicySkipEvent,
  signingKey: Uint8Array,
): boolean {
  const expected = Buffer.from(
    signPolicySkipEvent(payloadOf(PolicySkipEventSchema.parse(event)), signingKey).slice(
      "hmac-sha256:".length,
    ),
    "hex",
  );
  const actual = Buffer.from(
    event.signature.slice("hmac-sha256:".length),
    "hex",
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
