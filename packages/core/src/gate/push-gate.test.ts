import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createPushBypassAuthorization } from "../bypass/push-bypass";
import type { ActiveCheckSession, FreeTextQuestion } from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import { resolveOutgoingPush } from "../git/outgoing-push";
import {
  prepareCommitReverification,
  removeCommitReverificationWorktree,
} from "../git/reverify-commit";
import { loadRepositoryPolicy } from "../receipt/repository-policy";
import { loadOrCreateSigningKey } from "../receipt/signing-key";
import { issueVerificationReceipt } from "../receipt/verification-receipt";
import { replacePushBypassAuthorization } from "../storage/push-bypass-store";
import { saveVerificationReceipt } from "../storage/receipt-store";
import { evaluatePushGate } from "./push-gate";

const temporaryRepositories: string[] = [];
const HASH = `sha256:${"a".repeat(64)}`;

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
    encoding: "utf8",
  }).trim();
}

function commit(repository: string, message: string): void {
  git(repository, [
    "-c",
    "user.name=CruxCue",
    "-c",
    "user.email=dev@cruxcue.local",
    "commit",
    "-qm",
    message,
  ]);
}

async function issueMediumReceipt(repository: string): Promise<void> {
  const identity = await captureChangeIdentity(repository);
  const question = (id: string, knowledgeArea: "runtime_behavior" | "validation"): FreeTextQuestion => ({
    id,
    type: "free_text",
    blocking: true,
    critical: false,
    knowledgeArea,
    question: "What changes?",
    evidence: [
      {
        file: "Service.java",
        lineStart: 1,
        lineEnd: 1,
        contentHash: HASH,
      },
    ],
    requiredConcepts: ["behavior"],
  });
  const questions = [
    question("q1", "runtime_behavior"),
    question("q2", "validation"),
  ];
  const session: ActiveCheckSession = {
    version: 1,
    identity,
    context: {
      version: 1,
      changeId: identity.changeId,
      risk: { level: "medium", reasons: ["Java behavior changed."] },
      provider: "fake",
      model: "test",
      snippets: [
        {
          kind: "changed_symbol",
          file: "Service.java",
          lineStart: 1,
          lineEnd: 1,
          content: "class Service {}",
          contentHash: HASH,
          redactions: [],
        },
      ],
      excludedFiles: [],
      approximateBytes: 1,
      coverage: { version: 1, complete: true, omissions: [] },
    },
    question: questions[1]!,
    questions,
    questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
    createdAt: new Date().toISOString(),
    questionEvaluations: questions.map((candidate) => ({
      questionId: candidate.id,
      evaluatedAt: new Date().toISOString(),
      result: {
        questionId: candidate.id,
        passed: true,
        coveredConcepts: ["behavior"],
        missingConcepts: [],
        feedback: "Complete.",
      },
    })),
    evaluation: {
      evaluatedAt: new Date().toISOString(),
      result: {
        questionId: questions[1]!.id,
        passed: true,
        coveredConcepts: ["behavior"],
        missingConcepts: [],
        feedback: "Complete.",
      },
    },
  };
  const [key, policy] = await Promise.all([
    loadOrCreateSigningKey(repository),
    loadRepositoryPolicy(repository),
  ]);
  await saveVerificationReceipt(
    repository,
    issueVerificationReceipt(session, identity, key, {
      toolVersion: "test",
      policy: policy.enforcement,
    }),
  );
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("push gate", () => {
  it("resolves new branches, multiple updates, and branch deletions without duplicate commits", async () => {
    const remote = await mkdtemp(join(tmpdir(), "cruxcue-edge-remote-"));
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-edge-push-"));
    temporaryRepositories.push(remote, repository);
    git(remote, ["init", "--bare", "-q"]);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    await writeFile(join(repository, "README.md"), "baseline\n");
    git(repository, ["add", "."]);
    commit(repository, "baseline");
    git(repository, ["remote", "add", "origin", remote]);
    git(repository, ["push", "-q", "-u", "origin", "main"]);
    git(repository, ["switch", "-q", "-c", "feature"]);
    await writeFile(join(repository, "README.md"), "baseline\nfeature\n");
    git(repository, ["add", "."]);
    commit(repository, "feature");
    const tip = git(repository, ["rev-parse", "HEAD"]);
    const zero = "0".repeat(40);
    const snapshot = await resolveOutgoingPush(
      repository,
      "origin",
      `refs/heads/feature ${tip} refs/heads/feature ${zero}\nrefs/heads/feature ${tip} refs/heads/copy ${zero}\n`,
    );
    expect(snapshot.commits.map((candidate) => candidate.oid)).toEqual([tip]);
    expect(snapshot.commits[0]?.localRefs).toEqual(["refs/heads/feature"]);

    const deletion = await resolveOutgoingPush(
      repository,
      "origin",
      `${zero} ${zero} refs/heads/old ${tip}\n`,
    );
    expect(deletion.commits).toEqual([]);
    await expect(evaluatePushGate(repository, deletion)).resolves.toMatchObject({
      allowed: true,
      via: "no_outgoing_commits",
    });
  });

  it("matches exact committed base/tree receipts and consumes an exact push bypass once", async () => {
    const remote = await mkdtemp(join(tmpdir(), "cruxcue-remote-"));
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-push-"));
    temporaryRepositories.push(remote, repository);
    git(remote, ["init", "--bare", "-q"]);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    await writeFile(join(repository, "Service.java"), "class Service {}\n");
    git(repository, ["add", "."]);
    commit(repository, "baseline");
    git(repository, ["remote", "add", "origin", remote]);
    git(repository, ["push", "-q", "-u", "origin", "main"]);
    const remoteOid = git(repository, ["rev-parse", "HEAD"]);

    await writeFile(
      join(repository, "Service.java"),
      "class Service { void verified() {} }\n",
    );
    git(repository, ["add", "."]);
    await issueMediumReceipt(repository);
    commit(repository, "verified change");
    const verifiedOid = git(repository, ["rev-parse", "HEAD"]);
    const verifiedSnapshot = await resolveOutgoingPush(
      repository,
      "origin",
      `refs/heads/main ${verifiedOid} refs/heads/main ${remoteOid}\n`,
    );
    await expect(evaluatePushGate(repository, verifiedSnapshot)).resolves.toMatchObject({
      allowed: true,
      via: "receipts",
      verifiedCommits: [{ commit: { oid: verifiedOid } }],
    });

    await writeFile(
      join(repository, "Service.java"),
      "class Service { void unverified() {} }\n",
    );
    git(repository, ["add", "."]);
    commit(repository, "unverified change");
    const tipOid = git(repository, ["rev-parse", "HEAD"]);
    const blockedSnapshot = await resolveOutgoingPush(
      repository,
      "origin",
      `refs/heads/main ${tipOid} refs/heads/main ${remoteOid}\n`,
    );
    await expect(evaluatePushGate(repository, blockedSnapshot)).resolves.toMatchObject({
      allowed: false,
      unverifiedCommits: [
        {
          commit: { oid: tipOid },
          reasons: ["missing_commit_receipt"],
        },
      ],
    });

    const prepared = await prepareCommitReverification(repository, tipOid);
    await expect(removeCommitReverificationWorktree(repository, repository))
      .rejects.toThrow("Refusing to remove a worktree that CruxCue did not prepare.");
    const preparedIdentity = await captureChangeIdentity(prepared.worktreePath);
    expect(preparedIdentity).toMatchObject({
      branch: "DETACHED",
      baseCommitOid: verifiedOid,
      indexTreeOid: git(repository, ["rev-parse", `${tipOid}^{tree}`]),
    });
    await removeCommitReverificationWorktree(
      repository,
      prepared.worktreePath,
    );

    const [key, policy] = await Promise.all([
      loadOrCreateSigningKey(repository),
      loadRepositoryPolicy(repository),
    ]);
    const authorization = createPushBypassAuthorization(blockedSnapshot, key, {
      reason: "Provider outage requires this exact push to proceed now.",
      policy: policy.enforcement,
    });
    await replacePushBypassAuthorization(repository, authorization, key);
    await expect(evaluatePushGate(repository, blockedSnapshot)).resolves.toMatchObject({
      allowed: true,
      via: "bypass",
      authorization: { authorizationId: authorization.authorizationId },
    });
    await expect(evaluatePushGate(repository, blockedSnapshot)).resolves.toMatchObject({
      allowed: false,
      bypassReasons: ["missing_push_bypass"],
    });
  });
});
