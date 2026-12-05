import { createHmac, timingSafeEqual } from "node:crypto";

import {
  VerificationReceiptPayloadSchema,
  VerificationReceiptSchema,
  type ActiveCheckSession,
  type ChangeIdentity,
  type VerificationReceipt,
  type VerificationReceiptPayload,
} from "../domain/schemas";
import { assertActiveCheckMatchesChange } from "../storage/active-check-store";
import {
  computePolicyHash,
  DEFAULT_ENFORCEMENT_POLICY,
  requiredBlockingQuestionsForRisk,
  type EnforcementPolicy,
} from "./policy";

const RECEIPT_SIGNATURE_PREFIX = "cruxcue-receipt-signature-v1";

function canonicalReceiptPayload(payload: VerificationReceiptPayload): string {
  const validated = VerificationReceiptPayloadSchema.parse(payload);
  return JSON.stringify({
    version: validated.version,
    ...(validated.evidenceCoverageVersion === undefined ? {} : { evidenceCoverageVersion: validated.evidenceCoverageVersion }),
    repositoryId: validated.repositoryId,
    branch: validated.branch,
    baseCommitOid: validated.baseCommitOid,
    indexTreeOid: validated.indexTreeOid,
    changeId: validated.changeId,
    policyHash: validated.policyHash,
    riskLevel: validated.riskLevel,
    questionSetId: validated.questionSetId,
    blockingQuestions: validated.blockingQuestions,
    passedQuestions: validated.passedQuestions,
    criticalQuestionsPassed: validated.criticalQuestionsPassed,
    createdAt: validated.createdAt,
    toolVersion: validated.toolVersion,
  });
}

export function signReceiptPayload(
  payload: VerificationReceiptPayload,
  signingKey: Uint8Array,
): `hmac-sha256:${string}` {
  const signature = createHmac("sha256", signingKey)
    .update(RECEIPT_SIGNATURE_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(canonicalReceiptPayload(payload), "utf8")
    .digest("hex");
  return `hmac-sha256:${signature}`;
}

function receiptPayload(receipt: VerificationReceipt): VerificationReceiptPayload {
  const { signature: _signature, ...payload } = receipt;
  return VerificationReceiptPayloadSchema.parse(payload);
}

export function verifyReceiptSignature(
  receipt: VerificationReceipt,
  signingKey: Uint8Array,
): boolean {
  const validated = VerificationReceiptSchema.parse(receipt);
  const expected = Buffer.from(
    signReceiptPayload(receiptPayload(validated), signingKey).slice(
      "hmac-sha256:".length,
    ),
    "hex",
  );
  const actual = Buffer.from(
    validated.signature.slice("hmac-sha256:".length),
    "hex",
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface IssueReceiptOptions {
  readonly toolVersion: string;
  readonly createdAt?: string;
  readonly policy?: EnforcementPolicy;
}

export function issueVerificationReceipt(
  session: ActiveCheckSession,
  identity: ChangeIdentity,
  signingKey: Uint8Array,
  options: IssueReceiptOptions,
): VerificationReceipt {
  assertActiveCheckMatchesChange(session, identity);
  if (session.context.coverage?.complete !== true || session.context.coverage.omissions.length !== 0) {
    throw new Error("Complete before/after evidence coverage is required. Prepare a new review before issuing a receipt.");
  }
  const evaluation = session.evaluation?.result;
  if (evaluation === undefined || !evaluation.passed) {
    throw new Error(
      "A passing answer evaluation is required before issuing a receipt.",
    );
  }
  if (evaluation.questionId !== session.question.id) {
    throw new Error("The passing evaluation does not match the active question.");
  }

  const policy = options.policy ?? DEFAULT_ENFORCEMENT_POLICY;
  const questions = session.questions ?? [session.question];
  const evaluations = [...(session.questionEvaluations ?? [])];
  if (!evaluations.some((candidate) => candidate.questionId === evaluation.questionId)) {
    evaluations.push({
      questionId: evaluation.questionId,
      evaluatedAt: session.evaluation?.evaluatedAt ?? options.createdAt ?? new Date().toISOString(),
      result: evaluation,
    });
  }
  const blocking = questions.filter((question) => question.blocking);
  const blockingQuestions = blocking.length;
  const passedQuestions = blocking.filter((question) =>
    evaluations.some(
      (candidate) =>
        candidate.questionId === question.id && candidate.result.passed,
    ),
  ).length;
  const requiredBlockingQuestions = requiredBlockingQuestionsForRisk(
    policy,
    session.context.risk.level,
  );
  if (blockingQuestions < requiredBlockingQuestions) {
    throw new Error(
      `The active check contains ${blockingQuestions} required question(s), but enforcement requires ${requiredBlockingQuestions}. Refresh the workflow to add the missing evidence-grounded question.`,
    );
  }
  if (
    policy.requireAllBlockingQuestionsPassed &&
    passedQuestions !== blockingQuestions
  ) {
    throw new Error("Every blocking question must pass before issuing a receipt.");
  }
  const criticalQuestionsPassed = questions
    .filter((question) => question.blocking && question.critical)
    .every((question) =>
      evaluations.some(
        (candidate) =>
          candidate.questionId === question.id && candidate.result.passed,
      ),
    );
  if (policy.requireCriticalQuestionsPassed && !criticalQuestionsPassed) {
    throw new Error("A critical question has not passed.");
  }

  const payload = VerificationReceiptPayloadSchema.parse({
    version: 1,
    evidenceCoverageVersion: 1,
    repositoryId: identity.repositoryId,
    branch: identity.branch,
    baseCommitOid: identity.baseCommitOid,
    indexTreeOid: identity.indexTreeOid,
    changeId: identity.changeId,
    policyHash: computePolicyHash(policy),
    riskLevel: session.context.risk.level,
    questionSetId: session.questionSetId,
    blockingQuestions,
    passedQuestions,
    criticalQuestionsPassed,
    createdAt: options.createdAt ?? new Date().toISOString(),
    toolVersion: options.toolVersion,
  });
  return VerificationReceiptSchema.parse({
    ...payload,
    signature: signReceiptPayload(payload, signingKey),
  });
}

export interface ReceiptValidationResult {
  readonly valid: boolean;
  readonly reasons: readonly string[];
}

export function validateReceiptForChange(
  receipt: VerificationReceipt,
  identity: ChangeIdentity,
  signingKey: Uint8Array,
  policy: EnforcementPolicy = DEFAULT_ENFORCEMENT_POLICY,
  now = new Date(),
): ReceiptValidationResult {
  const reasons: string[] = [];
  if (receipt.evidenceCoverageVersion !== 1) reasons.push("evidence_coverage_outdated");
  if (!verifyReceiptSignature(receipt, signingKey)) reasons.push("invalid_signature");
  if (receipt.repositoryId !== identity.repositoryId)
    reasons.push("repository_changed");
  if (receipt.branch !== identity.branch) reasons.push("branch_changed");
  if (receipt.baseCommitOid !== identity.baseCommitOid)
    reasons.push("base_commit_changed");
  if (receipt.indexTreeOid !== identity.indexTreeOid)
    reasons.push("staged_tree_changed");
  if (receipt.changeId !== identity.changeId) reasons.push("change_id_changed");
  if (receipt.policyHash !== computePolicyHash(policy))
    reasons.push("policy_changed");
  if (
    receipt.blockingQuestions <
    requiredBlockingQuestionsForRisk(policy, receipt.riskLevel)
  )
    reasons.push("insufficient_questions");
  if (
    policy.requireAllBlockingQuestionsPassed &&
    receipt.passedQuestions !== receipt.blockingQuestions
  )
    reasons.push("blocking_question_failed");
  if (policy.requireCriticalQuestionsPassed && !receipt.criticalQuestionsPassed)
    reasons.push("critical_question_failed");
  const createdAt = Date.parse(receipt.createdAt);
  if (createdAt > now.getTime()) reasons.push("receipt_not_yet_valid");
  if (createdAt + policy.receiptTtlMinutes * 60_000 <= now.getTime())
    reasons.push("receipt_expired");
  return { valid: reasons.length === 0, reasons };
}
