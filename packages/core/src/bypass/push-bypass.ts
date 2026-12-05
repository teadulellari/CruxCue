import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import {
  PushBypassAuditEventPayloadSchema,
  PushBypassAuditEventSchema,
  PushBypassAuthorizationPayloadSchema,
  PushBypassAuthorizationSchema,
  type OutgoingPushSnapshot,
  type PushBypassAuditEvent,
  type PushBypassAuditEventPayload,
  type PushBypassAuthorization,
  type PushBypassAuthorizationPayload,
} from "../domain/schemas";
import {
  computePolicyHash,
  DEFAULT_ENFORCEMENT_POLICY,
  type EnforcementPolicy,
} from "../receipt/policy";

const AUTHORIZATION_PREFIX = "cruxcue-push-bypass-v1";
const EVENT_PREFIX = "cruxcue-push-bypass-event-v1";
const DEFAULT_TTL_MS = 10 * 60 * 1_000;
const MAXIMUM_TTL_MS = 60 * 60 * 1_000;

function canonicalAuthorization(
  payload: PushBypassAuthorizationPayload,
): string {
  return JSON.stringify(PushBypassAuthorizationPayloadSchema.parse(payload));
}

function authorizationPayload(
  authorization: PushBypassAuthorization,
): PushBypassAuthorizationPayload {
  const { signature: _signature, ...payload } = authorization;
  return PushBypassAuthorizationPayloadSchema.parse(payload);
}

export function signPushBypassAuthorization(
  payload: PushBypassAuthorizationPayload,
  key: Uint8Array,
): `hmac-sha256:${string}` {
  return `hmac-sha256:${createHmac("sha256", key)
    .update(AUTHORIZATION_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(canonicalAuthorization(payload), "utf8")
    .digest("hex")}`;
}

export function verifyPushBypassSignature(
  authorization: PushBypassAuthorization,
  key: Uint8Array,
): boolean {
  const expected = Buffer.from(
    signPushBypassAuthorization(authorizationPayload(authorization), key).slice(
      "hmac-sha256:".length,
    ),
    "hex",
  );
  const actual = Buffer.from(
    authorization.signature.slice("hmac-sha256:".length),
    "hex",
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function createPushBypassAuthorization(
  snapshot: OutgoingPushSnapshot,
  key: Uint8Array,
  options: {
    readonly reason: string;
    readonly riskLevel?: "low" | "medium" | "high";
    readonly createdAt?: Date;
    readonly ttlMilliseconds?: number;
    readonly policy?: EnforcementPolicy;
  },
): PushBypassAuthorization {
  const createdAt = options.createdAt ?? new Date();
  const ttl = options.ttlMilliseconds ?? DEFAULT_TTL_MS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAXIMUM_TTL_MS) {
    throw new Error("Push bypass lifetime must be between 1 ms and 60 minutes.");
  }
  const payload = PushBypassAuthorizationPayloadSchema.parse({
    version: 1,
    authorizationId: randomUUID(),
    repositoryId: snapshot.repositoryId,
    outgoingCommitSetHash: snapshot.outgoingCommitSetHash,
    policyHash: computePolicyHash(options.policy ?? DEFAULT_ENFORCEMENT_POLICY),
    riskLevel: options.riskLevel ?? "high",
    operation: "push",
    reason: options.reason,
    acknowledgedUnverifiedPush: true,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + ttl).toISOString(),
  });
  return PushBypassAuthorizationSchema.parse({
    ...payload,
    signature: signPushBypassAuthorization(payload, key),
  });
}

export function validatePushBypass(
  authorization: PushBypassAuthorization,
  snapshot: OutgoingPushSnapshot,
  key: Uint8Array,
  now = new Date(),
  policy: EnforcementPolicy = DEFAULT_ENFORCEMENT_POLICY,
): { readonly valid: boolean; readonly reasons: readonly string[] } {
  const reasons: string[] = [];
  if (!verifyPushBypassSignature(authorization, key))
    reasons.push("invalid_push_bypass_signature");
  if (authorization.repositoryId !== snapshot.repositoryId)
    reasons.push("push_bypass_repository_changed");
  if (authorization.outgoingCommitSetHash !== snapshot.outgoingCommitSetHash)
    reasons.push("push_bypass_commit_set_changed");
  if (authorization.policyHash !== computePolicyHash(policy))
    reasons.push("push_bypass_policy_changed");
  if (Date.parse(authorization.createdAt) > now.getTime())
    reasons.push("push_bypass_not_yet_valid");
  if (Date.parse(authorization.expiresAt) <= now.getTime())
    reasons.push("push_bypass_expired");
  return { valid: reasons.length === 0, reasons };
}

function canonicalAuditEvent(payload: PushBypassAuditEventPayload): string {
  return JSON.stringify(PushBypassAuditEventPayloadSchema.parse(payload));
}

export function createPushBypassAuditEvent(
  authorization: PushBypassAuthorization,
  key: Uint8Array,
  options: {
    readonly outcome: "consumed" | "superseded";
    readonly occurredAt?: Date;
    readonly replacementAuthorizationId?: string;
  },
): PushBypassAuditEvent {
  const payload = PushBypassAuditEventPayloadSchema.parse({
    version: 1,
    eventId: randomUUID(),
    outcome: options.outcome,
    occurredAt: (options.occurredAt ?? new Date()).toISOString(),
    authorization,
    ...(options.replacementAuthorizationId === undefined
      ? {}
      : { replacementAuthorizationId: options.replacementAuthorizationId }),
  });
  return PushBypassAuditEventSchema.parse({
    ...payload,
    signature: `hmac-sha256:${createHmac("sha256", key)
      .update(EVENT_PREFIX, "utf8")
      .update("\0", "utf8")
      .update(canonicalAuditEvent(payload), "utf8")
      .digest("hex")}`,
  });
}

export function verifyPushBypassAuditEventSignature(
  event: PushBypassAuditEvent,
  key: Uint8Array,
): boolean {
  const { signature: _signature, ...payload } =
    PushBypassAuditEventSchema.parse(event);
  const expectedSignature = `hmac-sha256:${createHmac("sha256", key)
    .update(EVENT_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(
      canonicalAuditEvent(PushBypassAuditEventPayloadSchema.parse(payload)),
      "utf8",
    )
    .digest("hex")}`;
  const expectedBytes = Buffer.from(expectedSignature.slice(12), "hex");
  const actualBytes = Buffer.from(event.signature.slice(12), "hex");
  return (
    expectedBytes.length === actualBytes.length &&
    timingSafeEqual(expectedBytes, actualBytes)
  );
}
