import type {
  ChangeIdentity,
  OutgoingCommit,
  OutgoingPushSnapshot,
  PushBypassAuditEvent,
  PushBypassAuthorization,
  VerificationReceipt,
} from "../domain/schemas";
import { loadRepositoryPolicy } from "../receipt/repository-policy";
import { loadSigningKey } from "../receipt/signing-key";
import { validateReceiptForChange } from "../receipt/verification-receipt";
import { listVerificationReceipts } from "../storage/receipt-store";
import { savePendingPush } from "../storage/pending-push-store";
import {
  consumePushBypassAuthorization,
  loadPushBypassAuthorization,
  PushBypassNotFoundError,
} from "../storage/push-bypass-store";
import { validatePushBypass } from "../bypass/push-bypass";
import {
  BranchSynthesisNotFoundError,
  loadBranchSynthesis,
} from "../storage/branch-synthesis-store";
import { validateBranchSynthesis } from "./branch-synthesis";

export interface VerifiedOutgoingCommit {
  readonly commit: OutgoingCommit;
  readonly receipt: VerificationReceipt;
}

export interface UnverifiedOutgoingCommit {
  readonly commit: OutgoingCommit;
  readonly reasons: readonly string[];
  readonly recovery: string;
}

export type PushGateDecision =
  | {
      readonly allowed: true;
      readonly via: "receipts" | "no_outgoing_commits" | "bypass" | "disabled";
      readonly snapshot: OutgoingPushSnapshot;
      readonly verifiedCommits: readonly VerifiedOutgoingCommit[];
      readonly authorization?: PushBypassAuthorization;
      readonly auditEvent?: PushBypassAuditEvent;
    }
  | {
      readonly allowed: false;
      readonly snapshot: OutgoingPushSnapshot;
      readonly verifiedCommits: readonly VerifiedOutgoingCommit[];
      readonly unverifiedCommits: readonly UnverifiedOutgoingCommit[];
      readonly bypassReasons: readonly string[];
      readonly summaryReasons: readonly string[];
    };

function branchName(localRef: string): string {
  return localRef.startsWith("refs/heads/")
    ? localRef.slice("refs/heads/".length)
    : localRef;
}

function identityForCommit(
  repositoryRoot: string,
  repositoryId: string,
  branch: string,
  commit: OutgoingCommit,
): ChangeIdentity {
  return {
    version: 1,
    repositoryRoot,
    repositoryId,
    branch,
    baseCommitOid: commit.firstParentOid,
    indexTreeOid: commit.treeOid,
    changeId: commit.changeId,
  };
}

export async function evaluatePushGate(
  workingDirectory: string,
  snapshot: OutgoingPushSnapshot,
  now = new Date(),
): Promise<PushGateDecision> {
  if (snapshot.commits.length === 0) {
    return {
      allowed: true,
      via: "no_outgoing_commits",
      snapshot,
      verifiedCommits: [],
    };
  }
  const policy = await loadRepositoryPolicy(workingDirectory);
  if (!policy.enforcement.pushGateEnabled) {
    return {
      allowed: true,
      via: "disabled",
      snapshot,
      verifiedCommits: [],
    };
  }
  const [signingKey, receipts] = await Promise.all([
    loadSigningKey(workingDirectory),
    listVerificationReceipts(workingDirectory),
  ]);
  const verifiedCommits: VerifiedOutgoingCommit[] = [];
  const unverifiedCommits: UnverifiedOutgoingCommit[] = [];

  for (const commit of snapshot.commits) {
    const exactCandidates = receipts.filter(
      (receipt) =>
        receipt.repositoryId === snapshot.repositoryId &&
        receipt.baseCommitOid === commit.firstParentOid &&
        receipt.indexTreeOid === commit.treeOid &&
        receipt.changeId === commit.changeId,
    );
    let match: VerificationReceipt | undefined;
    const validationReasons: string[] = [];
    for (const receipt of exactCandidates) {
      for (const localRef of commit.localRefs) {
        const validation = validateReceiptForChange(
          receipt,
          identityForCommit(
            workingDirectory,
            snapshot.repositoryId,
            branchName(localRef),
            commit,
          ),
          signingKey,
          policy.enforcement,
          now,
        );
        const pushReasons = validation.reasons.filter(
          (reason) => reason !== "branch_changed",
        );
        if (pushReasons.length === 0) {
          match = receipt;
          break;
        }
        validationReasons.push(...pushReasons);
      }
      if (match !== undefined) break;
    }
    if (match !== undefined) {
      verifiedCommits.push({ commit, receipt: match });
      continue;
    }
    const rewritten = receipts.some(
      (receipt) =>
        receipt.repositoryId === snapshot.repositoryId &&
        receipt.indexTreeOid === commit.treeOid &&
        receipt.baseCommitOid !== commit.firstParentOid,
    );
    const reasons =
      exactCandidates.length === 0
        ? [rewritten ? "rewritten_history" : "missing_commit_receipt"]
        : [...new Set(validationReasons)];
    unverifiedCommits.push({
      commit,
      reasons,
      recovery:
        `Run cruxcue prepare-reverify ${commit.oid}, open the returned worktree, and complete its Understanding Check. The resulting exact base/tree receipt will unlock this commit without rewriting it.`,
    });
  }

  const tryBypass = async (): Promise<
    | {
        readonly decision: Extract<PushGateDecision, { allowed: true }>;
        readonly reasons: readonly [];
      }
    | { readonly reasons: readonly string[] }
  > => {
    try {
      const authorization = await loadPushBypassAuthorization(workingDirectory);
      const validation = validatePushBypass(
        authorization,
        snapshot,
        signingKey,
        now,
        policy.enforcement,
      );
      if (!validation.valid) return { reasons: validation.reasons };
      const auditEvent = await consumePushBypassAuthorization(
        workingDirectory,
        authorization.authorizationId,
        signingKey,
        now,
      );
      return {
        reasons: [],
        decision: {
          allowed: true,
          via: "bypass",
          snapshot,
          verifiedCommits,
          authorization,
          auditEvent,
        },
      };
    } catch (error) {
      return {
        reasons: [
          error instanceof PushBypassNotFoundError
            ? "missing_push_bypass"
            : "invalid_push_bypass_record",
        ],
      };
    }
  };

  let summaryReasons: string[] = [];
  if (
    unverifiedCommits.length === 0 &&
    policy.enforcement.requireBranchSummaryForHighRisk &&
    verifiedCommits.some((verified) => verified.receipt.riskLevel === "high")
  ) {
    try {
      const synthesis = await loadBranchSynthesis(workingDirectory);
      summaryReasons = [
        ...validateBranchSynthesis(
          synthesis,
          snapshot,
          policy.enforcement,
          signingKey,
        ).reasons,
      ];
    } catch (error) {
      summaryReasons = [
        error instanceof BranchSynthesisNotFoundError
          ? "missing_branch_synthesis"
          : "invalid_branch_synthesis_record",
      ];
    }
    if (summaryReasons.length === 0) {
      return { allowed: true, via: "receipts", snapshot, verifiedCommits };
    }
  }
  if (unverifiedCommits.length === 0 && summaryReasons.length === 0) {
    return { allowed: true, via: "receipts", snapshot, verifiedCommits };
  }
  const bypass = await tryBypass();
  if ("decision" in bypass) return bypass.decision;
  await savePendingPush(workingDirectory, snapshot);
  return {
    allowed: false,
    snapshot,
    verifiedCommits,
    unverifiedCommits,
    bypassReasons: bypass.reasons,
    summaryReasons,
  };
}
