import { join } from "node:path";

import type {
  ChangeIdentity,
  RiskAssessment,
  VerificationReceipt,
} from "../domain/schemas";
import { analyzeStagedChanges } from "../analyzer/staged-analysis";
import { GitCommandError, runGit } from "../git/git-command";
import { withWorkingTreeCandidateIndex } from "../git/working-tree-candidate";
import {
  SigningKeyNotFoundError,
  loadSigningKey,
} from "../receipt/signing-key";
import {
  loadRepositoryPolicy,
  type RepositoryPolicy,
} from "../receipt/repository-policy";
import { requiredBlockingQuestionsForRisk } from "../receipt/policy";
import { validateReceiptForChange } from "../receipt/verification-receipt";
import {
  VerificationReceiptNotFoundError,
  loadVerificationReceipt,
} from "../storage/receipt-store";

interface ReceiptGateStatusBase {
  readonly identity: ChangeIdentity;
}

export interface ValidReceiptGateStatus extends ReceiptGateStatusBase {
  readonly state: "valid";
  readonly receipt: VerificationReceipt;
  readonly reasons: readonly [];
}

export interface MissingReceiptGateStatus extends ReceiptGateStatusBase {
  readonly state: "missing";
  readonly reasons: readonly ["missing_receipt"];
}

export interface InvalidReceiptGateStatus extends ReceiptGateStatusBase {
  readonly state: "invalid";
  readonly receipt: VerificationReceipt;
  readonly reasons: readonly string[];
}

export interface PolicySkipGateStatus extends ReceiptGateStatusBase {
  readonly state: "not_required";
  readonly risk: RiskAssessment;
  readonly reasons: readonly [];
}

export type ReceiptGateStatus =
  | ValidReceiptGateStatus
  | MissingReceiptGateStatus
  | InvalidReceiptGateStatus
  | PolicySkipGateStatus;

export async function checkReceiptStatusForAnalysis(
  analysis: Awaited<ReturnType<typeof analyzeStagedChanges>>,
  repositoryPolicy: RepositoryPolicy,
  now = new Date(),
): Promise<ReceiptGateStatus> {
  const identity = analysis.identity;
  const policySkipStatus = async (): Promise<PolicySkipGateStatus | undefined> => {
    try {
      await loadSigningKey(identity.repositoryRoot);
    } catch (error) {
      if (error instanceof SigningKeyNotFoundError) return undefined;
      throw error;
    }
    return requiredBlockingQuestionsForRisk(
      repositoryPolicy.enforcement,
      analysis.risk.level,
    ) === 0
      ? { state: "not_required", identity, risk: analysis.risk, reasons: [] }
      : undefined;
  };
  let receipt: VerificationReceipt;
  try {
    receipt = await loadVerificationReceipt(identity.repositoryRoot);
  } catch (error) {
    if (error instanceof VerificationReceiptNotFoundError) {
      const skipped = await policySkipStatus();
      if (skipped !== undefined) return skipped;
      return { state: "missing", identity, reasons: ["missing_receipt"] };
    }
    throw error;
  }

  let signingKey: Buffer;
  try {
    signingKey = await loadSigningKey(identity.repositoryRoot);
  } catch (error) {
    if (error instanceof SigningKeyNotFoundError) {
      return {
        state: "invalid",
        identity,
        receipt,
        reasons: ["missing_signing_key"],
      };
    }
    throw error;
  }

  const validation = validateReceiptForChange(
    receipt,
    identity,
    signingKey,
    repositoryPolicy.enforcement,
    now,
  );
  if (validation.valid) {
    return { state: "valid", identity, receipt, reasons: [] };
  }
  const skipped = await policySkipStatus();
  return skipped ?? {
    state: "invalid",
    identity,
    receipt,
    reasons: validation.reasons,
  };
}

export async function checkStagedReceiptStatus(
  workingDirectory: string,
  now = new Date(),
): Promise<ReceiptGateStatus> {
  const [analysis, repositoryPolicy] = await Promise.all([
    analyzeStagedChanges(workingDirectory),
    loadRepositoryPolicy(workingDirectory),
  ]);
  return await checkReceiptStatusForAnalysis(analysis, repositoryPolicy, now);
}

export async function checkWorkingTreeReceiptStatus(
  workingDirectory: string,
  now = new Date(),
): Promise<ReceiptGateStatus> {
  return await withWorkingTreeCandidateIndex(
    workingDirectory,
    async ({ repositoryRoot, environment }) => {
      const [analysis, repositoryPolicy] = await Promise.all([
        analyzeStagedChanges(repositoryRoot, { environment }),
        loadRepositoryPolicy(repositoryRoot, { environment }),
      ]);
      return await checkReceiptStatusForAnalysis(
        analysis,
        repositoryPolicy,
        now,
      );
    },
  );
}

async function optionalCurrentBranchRef(
  repositoryRoot: string,
): Promise<string | undefined> {
  try {
    const ref = await runGit(["symbolic-ref", "-q", "HEAD"], {
      cwd: repositoryRoot,
    });
    return await runGit(
      ["rev-parse", "--path-format=absolute", "--git-path", ref],
      { cwd: repositoryRoot },
    );
  } catch (error) {
    if (error instanceof GitCommandError && error.exitCode === 1) {
      return undefined;
    }
    throw error;
  }
}

export async function resolveGateWatchPaths(
  workingDirectory: string,
): Promise<readonly string[]> {
  const repositoryRoot = await runGit(["rev-parse", "--show-toplevel"], {
    cwd: workingDirectory,
  });
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: repositoryRoot },
  );
  const [indexPath, headPath, receiptPath, currentBranchRef] =
    await Promise.all([
      runGit(
        ["rev-parse", "--path-format=absolute", "--git-path", "index"],
        { cwd: repositoryRoot },
      ),
      runGit(
        ["rev-parse", "--path-format=absolute", "--git-path", "HEAD"],
        { cwd: repositoryRoot },
      ),
      runGit(
        [
          "rev-parse",
          "--path-format=absolute",
          "--git-path",
          "cruxcue/receipt.json",
        ],
        { cwd: repositoryRoot },
      ),
      optionalCurrentBranchRef(repositoryRoot),
    ]);

  return [
    indexPath,
    headPath,
    receiptPath,
    join(commonGitDirectory, "cruxcue", "signing-key"),
    join(repositoryRoot, ".cruxcue.yml"),
    ...(currentBranchRef === undefined ? [] : [currentBranchRef]),
  ].filter((path, index, paths) => paths.indexOf(path) === index);
}
