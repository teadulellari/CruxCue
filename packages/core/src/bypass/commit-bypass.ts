import {
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import {
  BypassAuditEventPayloadSchema,
  BypassAuditEventSchema,
  CommitBypassAuthorizationPayloadSchema,
  CommitBypassAuthorizationSchema,
  type BypassAuditEvent,
  type BypassAuditEventPayload,
  type ChangeIdentity,
  type CommitBypassAuthorization,
  type CommitBypassAuthorizationPayload,
} from "../domain/schemas";
import {
  computePolicyHash,
  DEFAULT_ENFORCEMENT_POLICY,
  type EnforcementPolicy,
} from "../receipt/policy";

const AUTHORIZATION_SIGNATURE_PREFIX = "cruxcue-commit-bypass-v1";
const EVENT_SIGNATURE_PREFIX = "cruxcue-bypass-event-v1";
export const DEFAULT_BYPASS_TTL_MS = 10 * 60 * 1_000;
const MAXIMUM_BYPASS_TTL_MS = 60 * 60 * 1_000;

function canonicalAuthorization(
  payload: CommitBypassAuthorizationPayload,
): string {
  const value = CommitBypassAuthorizationPayloadSchema.parse(payload);
  return JSON.stringify({
    version: value.version,
    authorizationId: value.authorizationId,
    repositoryId: value.repositoryId,
    branch: value.branch,
    baseCommitOid: value.baseCommitOid,
    indexTreeOid: value.indexTreeOid,
    changeId: value.changeId,
    policyHash: value.policyHash,
    riskLevel: value.riskLevel,
    operation: value.operation,
    reason: value.reason,
    acknowledgedUnverifiedCommit: value.acknowledgedUnverifiedCommit,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
  });
}

function authorizationPayload(
  authorization: CommitBypassAuthorization,
): CommitBypassAuthorizationPayload {
  const { signature: _signature, ...payload } = authorization;
  return CommitBypassAuthorizationPayloadSchema.parse(payload);
}

export function signCommitBypassAuthorization(
  payload: CommitBypassAuthorizationPayload,
  signingKey: Uint8Array,
): `hmac-sha256:${string}` {
  const signature = createHmac("sha256", signingKey)
    .update(AUTHORIZATION_SIGNATURE_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(canonicalAuthorization(payload), "utf8")
    .digest("hex");
  return `hmac-sha256:${signature}`;
}

export function verifyCommitBypassSignature(
  authorization: CommitBypassAuthorization,
  signingKey: Uint8Array,
): boolean {
  const value = CommitBypassAuthorizationSchema.parse(authorization);
  const expected = Buffer.from(
    signCommitBypassAuthorization(
      authorizationPayload(value),
      signingKey,
    ).slice("hmac-sha256:".length),
    "hex",
  );
  const actual = Buffer.from(
    value.signature.slice("hmac-sha256:".length),
    "hex",
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface CreateCommitBypassOptions {
  readonly riskLevel: "low" | "medium" | "high";
  readonly reason: string;
  readonly createdAt?: Date;
  readonly ttlMilliseconds?: number;
  readonly authorizationId?: string;
  readonly policy?: EnforcementPolicy;
}

export function createCommitBypassAuthorization(
  identity: ChangeIdentity,
  signingKey: Uint8Array,
  options: CreateCommitBypassOptions,
): CommitBypassAuthorization {
  const ttl = options.ttlMilliseconds ?? DEFAULT_BYPASS_TTL_MS;
  if (!Number.isInteger(ttl) || ttl <= 0 || ttl > MAXIMUM_BYPASS_TTL_MS) {
    throw new Error("Bypass lifetime must be between 1 ms and 60 minutes.");
  }
  const createdAt = options.createdAt ?? new Date();
  const payload = CommitBypassAuthorizationPayloadSchema.parse({
    version: 1,
    authorizationId: options.authorizationId ?? randomUUID(),
    repositoryId: identity.repositoryId,
    branch: identity.branch,
    baseCommitOid: identity.baseCommitOid,
    indexTreeOid: identity.indexTreeOid,
    changeId: identity.changeId,
    policyHash: computePolicyHash(
      options.policy ?? DEFAULT_ENFORCEMENT_POLICY,
    ),
    riskLevel: options.riskLevel,
    operation: "commit",
    reason: options.reason,
    acknowledgedUnverifiedCommit: true,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + ttl).toISOString(),
  });
  return CommitBypassAuthorizationSchema.parse({
    ...payload,
    signature: signCommitBypassAuthorization(payload, signingKey),
  });
}

export interface BypassValidationResult {
  readonly valid: boolean;
  readonly reasons: readonly string[];
}

export function validateCommitBypassForChange(
  authorization: CommitBypassAuthorization,
  identity: ChangeIdentity,
  signingKey: Uint8Array,
  now = new Date(),
  policy: EnforcementPolicy = DEFAULT_ENFORCEMENT_POLICY,
): BypassValidationResult {
  const reasons: string[] = [];
  if (!verifyCommitBypassSignature(authorization, signingKey))
    reasons.push("invalid_bypass_signature");
  if (authorization.repositoryId !== identity.repositoryId)
    reasons.push("bypass_repository_changed");
  if (authorization.branch !== identity.branch)
    reasons.push("bypass_branch_changed");
  if (authorization.baseCommitOid !== identity.baseCommitOid)
    reasons.push("bypass_base_commit_changed");
  if (authorization.indexTreeOid !== identity.indexTreeOid)
    reasons.push("bypass_staged_tree_changed");
  if (authorization.changeId !== identity.changeId)
    reasons.push("bypass_change_id_changed");
  if (authorization.policyHash !== computePolicyHash(policy))
    reasons.push("bypass_policy_changed");
  if (Date.parse(authorization.createdAt) > now.getTime())
    reasons.push("bypass_not_yet_valid");
  if (Date.parse(authorization.expiresAt) <= now.getTime())
    reasons.push("bypass_expired");
  return { valid: reasons.length === 0, reasons };
}

function canonicalEvent(payload: BypassAuditEventPayload): string {
  const value = BypassAuditEventPayloadSchema.parse(payload);
  return JSON.stringify({
    version: value.version,
    eventId: value.eventId,
    outcome: value.outcome,
    occurredAt: value.occurredAt,
    authorization: value.authorization,
    replacementAuthorizationId: value.replacementAuthorizationId ?? null,
  });
}

export function createBypassAuditEvent(
  authorization: CommitBypassAuthorization,
  signingKey: Uint8Array,
  options: {
    readonly outcome: "consumed" | "superseded";
    readonly occurredAt?: Date;
    readonly replacementAuthorizationId?: string;
    readonly eventId?: string;
  },
): BypassAuditEvent {
  const payload = BypassAuditEventPayloadSchema.parse({
    version: 1,
    eventId: options.eventId ?? randomUUID(),
    outcome: options.outcome,
    occurredAt: (options.occurredAt ?? new Date()).toISOString(),
    authorization,
    ...(options.replacementAuthorizationId === undefined
      ? {}
      : { replacementAuthorizationId: options.replacementAuthorizationId }),
  });
  const signature = createHmac("sha256", signingKey)
    .update(EVENT_SIGNATURE_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(canonicalEvent(payload), "utf8")
    .digest("hex");
  return BypassAuditEventSchema.parse({
    ...payload,
    signature: `hmac-sha256:${signature}`,
  });
}

export function verifyBypassAuditEventSignature(
  event: BypassAuditEvent,
  signingKey: Uint8Array,
): boolean {
  const value = BypassAuditEventSchema.parse(event);
  const expected = createBypassAuditEvent(value.authorization, signingKey, {
    outcome: value.outcome,
    occurredAt: new Date(value.occurredAt),
    ...(value.replacementAuthorizationId === undefined
      ? {}
      : { replacementAuthorizationId: value.replacementAuthorizationId }),
    eventId: value.eventId,
  }).signature;
  const expectedBytes = Buffer.from(
    expected.slice("hmac-sha256:".length),
    "hex",
  );
  const actualBytes = Buffer.from(
    value.signature.slice("hmac-sha256:".length),
    "hex",
  );
  return (
    expectedBytes.length === actualBytes.length &&
    timingSafeEqual(expectedBytes, actualBytes)
  );
}
