import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import {
  BranchSynthesisPayloadSchema,
  BranchSynthesisSchema,
  type BranchSynthesis,
  type BranchSynthesisPayload,
  type OutgoingPushSnapshot,
} from "../domain/schemas";
import { computePolicyHash, type EnforcementPolicy } from "../receipt/policy";

const SIGNATURE_PREFIX = "cruxcue-branch-synthesis-v1";

function payloadOf(synthesis: BranchSynthesis): BranchSynthesisPayload {
  const { signature: _signature, ...payload } = synthesis;
  return BranchSynthesisPayloadSchema.parse(payload);
}

function sign(
  payload: BranchSynthesisPayload,
  key: Uint8Array,
): `hmac-sha256:${string}` {
  return `hmac-sha256:${createHmac("sha256", key)
    .update(SIGNATURE_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(JSON.stringify(BranchSynthesisPayloadSchema.parse(payload)), "utf8")
    .digest("hex")}`;
}

export function createBranchSynthesis(
  snapshot: OutgoingPushSnapshot,
  policy: EnforcementPolicy,
  key: Uint8Array,
  sections: {
    readonly intent: string;
    readonly runtimeBehavior: string;
    readonly failureRisk: string;
    readonly rollback: string;
    readonly validation: string;
  },
  createdAt = new Date(),
): BranchSynthesis {
  const payload = BranchSynthesisPayloadSchema.parse({
    version: 1,
    synthesisId: randomUUID(),
    repositoryId: snapshot.repositoryId,
    outgoingCommitSetHash: snapshot.outgoingCommitSetHash,
    policyHash: computePolicyHash(policy),
    ...sections,
    createdAt: createdAt.toISOString(),
  });
  return BranchSynthesisSchema.parse({
    ...payload,
    signature: sign(payload, key),
  });
}

export function validateBranchSynthesis(
  synthesis: BranchSynthesis,
  snapshot: OutgoingPushSnapshot,
  policy: EnforcementPolicy,
  key: Uint8Array,
): { readonly valid: boolean; readonly reasons: readonly string[] } {
  const reasons: string[] = [];
  const expected = Buffer.from(sign(payloadOf(synthesis), key).slice(12), "hex");
  const actual = Buffer.from(synthesis.signature.slice(12), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    reasons.push("invalid_branch_synthesis_signature");
  }
  if (synthesis.repositoryId !== snapshot.repositoryId)
    reasons.push("branch_synthesis_repository_changed");
  if (synthesis.outgoingCommitSetHash !== snapshot.outgoingCommitSetHash)
    reasons.push("branch_synthesis_commit_set_changed");
  if (synthesis.policyHash !== computePolicyHash(policy))
    reasons.push("branch_synthesis_policy_changed");
  return { valid: reasons.length === 0, reasons };
}
