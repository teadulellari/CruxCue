import type {
  BypassAuditEvent,
  ChangeIdentity,
  CommitBypassAuthorization,
  PolicySkipEvent,
  VerificationReceipt,
} from "../domain/schemas";
import { analyzeStagedChanges } from "../analyzer/staged-analysis";
import { captureChangeIdentity } from "../git/change-identity";
import {
  validateCommitBypassForChange,
} from "../bypass/commit-bypass";
import {
  SigningKeyNotFoundError,
  loadSigningKey,
} from "../receipt/signing-key";
import { loadRepositoryPolicy } from "../receipt/repository-policy";
import { requiredBlockingQuestionsForRisk } from "../receipt/policy";
import { validateReceiptForChange } from "../receipt/verification-receipt";
import { createPolicySkipEvent } from "./policy-skip";
import {
  CommitBypassNotFoundError,
  consumeCommitBypassAuthorization,
  loadCommitBypassAuthorization,
} from "../storage/bypass-store";
import {
  VerificationReceiptNotFoundError,
  loadVerificationReceipt,
} from "../storage/receipt-store";
import { savePolicySkipEvent } from "../storage/policy-skip-store";

interface CommitGateDecisionBase {
  readonly identity: ChangeIdentity;
}

export interface ReceiptCommitGateDecision extends CommitGateDecisionBase {
  readonly allowed: true;
  readonly via: "receipt";
  readonly receipt: VerificationReceipt;
}

export interface BypassCommitGateDecision extends CommitGateDecisionBase {
  readonly allowed: true;
  readonly via: "bypass";
  readonly authorization: CommitBypassAuthorization;
  readonly auditEvent: BypassAuditEvent;
}

export interface PolicySkipCommitGateDecision extends CommitGateDecisionBase {
  readonly allowed: true;
  readonly via: "policy_skip";
  readonly event: PolicySkipEvent;
}

export interface BlockedCommitGateDecision extends CommitGateDecisionBase {
  readonly allowed: false;
  readonly reasons: readonly string[];
}

export type CommitGateDecision =
  | ReceiptCommitGateDecision
  | BypassCommitGateDecision
  | PolicySkipCommitGateDecision
  | BlockedCommitGateDecision;

export async function evaluateCommitGate(
  workingDirectory: string,
  now = new Date(),
): Promise<CommitGateDecision> {
  const identity = await captureChangeIdentity(workingDirectory);
  const repositoryPolicy = await loadRepositoryPolicy(identity.repositoryRoot);
  const reasons: string[] = [];
  let signingKey: Buffer | undefined;

  try {
    signingKey = await loadSigningKey(identity.repositoryRoot);
  } catch (error) {
    if (error instanceof SigningKeyNotFoundError) {
      reasons.push("missing_signing_key");
    } else {
      throw error;
    }
  }

  try {
    const receipt = await loadVerificationReceipt(identity.repositoryRoot);
    if (signingKey !== undefined) {
      const validation = validateReceiptForChange(
        receipt,
        identity,
        signingKey,
        repositoryPolicy.enforcement,
        now,
      );
      if (validation.valid) {
        return { allowed: true, via: "receipt", identity, receipt };
      }
      reasons.push(...validation.reasons);
    }
  } catch (error) {
    reasons.push(
      error instanceof VerificationReceiptNotFoundError
        ? "missing_receipt"
        : "invalid_receipt_record",
    );
  }

  const analysis = await analyzeStagedChanges(identity.repositoryRoot);
  if (
    signingKey !== undefined &&
    requiredBlockingQuestionsForRisk(
      repositoryPolicy.enforcement,
      analysis.risk.level,
    ) === 0
  ) {
    const event = createPolicySkipEvent(
      identity,
      repositoryPolicy.policyHash,
      analysis.risk,
      signingKey,
      now,
    );
    await savePolicySkipEvent(identity.repositoryRoot, event);
    return { allowed: true, via: "policy_skip", identity, event };
  }

  let authorization: CommitBypassAuthorization;
  try {
    authorization = await loadCommitBypassAuthorization(
      identity.repositoryRoot,
    );
  } catch (error) {
    reasons.push(
      error instanceof CommitBypassNotFoundError
        ? "missing_commit_bypass"
        : "invalid_bypass_record",
    );
    return {
      allowed: false,
      identity,
      reasons: [...new Set(reasons)],
    };
  }

  if (signingKey === undefined) {
    return {
      allowed: false,
      identity,
      reasons: [...new Set(reasons)],
    };
  }
  const validation = validateCommitBypassForChange(
    authorization,
    identity,
    signingKey,
    now,
    repositoryPolicy.enforcement,
  );
  if (!validation.valid) {
    return {
      allowed: false,
      identity,
      reasons: [...new Set([...reasons, ...validation.reasons])],
    };
  }

  try {
    const auditEvent = await consumeCommitBypassAuthorization(
      identity.repositoryRoot,
      authorization.authorizationId,
      signingKey,
      now,
    );
    return {
      allowed: true,
      via: "bypass",
      identity,
      authorization,
      auditEvent,
    };
  } catch (error) {
    return {
      allowed: false,
      identity,
      reasons: [
        ...new Set([
          ...reasons,
          error instanceof CommitBypassNotFoundError
            ? "bypass_already_consumed"
            : "bypass_consumption_failed",
        ]),
      ],
    };
  }
}
