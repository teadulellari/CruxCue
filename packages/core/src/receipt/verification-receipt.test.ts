import { execFileSync } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ActiveCheckSession } from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import {
  loadVerificationReceipt,
  saveVerificationReceipt,
} from "../storage/receipt-store";
import { computePolicyHash, DEFAULT_ENFORCEMENT_POLICY } from "./policy";
import { loadOrCreateSigningKey } from "./signing-key";
import {
  issueVerificationReceipt,
  signReceiptPayload,
  validateReceiptForChange,
  verifyReceiptSignature,
} from "./verification-receipt";

const temporaryRepositories: string[] = [];
const CONTENT_HASH = `sha256:${"c".repeat(64)}`;

function git(repository: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: repository,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  }).trim();
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("verification receipts", () => {
  it("signs, stores, validates, and invalidates only after the index changes", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-receipt-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const sourcePath = join(repository, "UserService.java");
    await writeFile(sourcePath, "class UserService {}\n");
    git(repository, ["add", "."]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "baseline",
    ]);
    await writeFile(sourcePath, "class UserService { void getUser() {} }\n");
    git(repository, ["add", "."]);
    const identity = await captureChangeIdentity(repository);
    const session: ActiveCheckSession = {
      version: 1,
      identity,
      context: {
        version: 1,
        changeId: identity.changeId,
        risk: { level: "low", reasons: ["Legacy single-question fixture."] },
        provider: "fake",
        model: "test-model",
        snippets: [
          {
            kind: "changed_symbol",
            file: "UserService.java",
            symbol: "UserService.getUser",
            lineStart: 1,
            lineEnd: 1,
            content: "void getUser() {}",
            contentHash: CONTENT_HASH,
            redactions: [],
          },
        ],
        excludedFiles: [],
        approximateBytes: 1,
        coverage: { version: 1, complete: true, omissions: [] },
      },
      question: {
        id: "question-1",
        type: "free_text",
        blocking: true,
        critical: true,
        knowledgeArea: "runtime_behavior",
        question: "What happens?",
        evidence: [
          {
            file: "UserService.java",
            symbol: "UserService.getUser",
            lineStart: 1,
            lineEnd: 1,
            contentHash: CONTENT_HASH,
          },
        ],
        requiredConcepts: ["behavior"],
      },
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T10:00:00.000Z",
      evaluation: {
        evaluatedAt: "2026-08-20T10:01:00.000Z",
        result: {
          questionId: "question-1",
          passed: true,
          coveredConcepts: ["behavior"],
          missingConcepts: [],
          feedback: "Complete.",
        },
      },
    };
    const key = await loadOrCreateSigningKey(repository);
    const validationQuestion = {
      ...session.question,
      id: "question-2",
      knowledgeArea: "validation" as const,
      question: "How is this validated?",
      critical: false,
    };
    const validationResult = {
      ...session.evaluation!.result,
      questionId: validationQuestion.id,
    };
    const mediumSession: ActiveCheckSession = {
      ...session,
      context: {
        ...session.context,
        risk: { level: "medium", reasons: ["Business behavior changed."] },
      },
      question: validationQuestion,
      questions: [session.question, validationQuestion],
      evaluation: {
        evaluatedAt: "2026-08-20T10:01:30.000Z",
        result: validationResult,
      },
      questionEvaluations: [
        {
          questionId: session.question.id,
          evaluatedAt: session.evaluation!.evaluatedAt,
          result: session.evaluation!.result,
        },
        {
          questionId: validationQuestion.id,
          evaluatedAt: "2026-08-20T10:01:30.000Z",
          result: validationResult,
        },
      ],
    };
    const multiQuestionReceipt = issueVerificationReceipt(
      mediumSession,
      identity,
      key,
      {
        toolVersion: "0.0.0-test",
        createdAt: "2026-08-20T10:01:45.000Z",
      },
    );
    expect(multiQuestionReceipt).toMatchObject({
      riskLevel: "medium",
      blockingQuestions: 2,
      passedQuestions: 2,
    });
    const coachingQuestion = {
      ...session.question,
      id: "coaching-question",
      blocking: false,
      critical: true,
    };
    const receiptIgnoringOptionalCriticalCoaching = issueVerificationReceipt(
      {
        ...mediumSession,
        questions: [coachingQuestion, ...mediumSession.questions!],
      },
      identity,
      key,
      {
        toolVersion: "0.0.0-test",
        createdAt: "2026-08-20T10:01:46.000Z",
      },
    );
    expect(receiptIgnoringOptionalCriticalCoaching).toMatchObject({
      blockingQuestions: 2,
      passedQuestions: 2,
      criticalQuestionsPassed: true,
    });
    const receipt = issueVerificationReceipt(session, identity, key, {
      toolVersion: "0.0.0-test",
      createdAt: "2026-08-20T10:02:00.000Z",
    });
    const validationTime = new Date("2026-08-20T10:02:01.000Z");
    for (const coverage of [undefined, { version: 1 as const, complete: false, omissions: [{ file: "ignored.py", reason: "Excluded" }] }]) {
      expect(() => issueVerificationReceipt({ ...session, context: { ...session.context, coverage } }, identity, key, { toolVersion: "test" })).toThrow("Complete before/after evidence coverage is required");
    }
    const { signature: _signature, evidenceCoverageVersion: _coverageVersion, ...legacyPayload } = receipt;
    const legacyReceipt = { ...legacyPayload, signature: signReceiptPayload(legacyPayload, key) };
    expect(verifyReceiptSignature(legacyReceipt, key)).toBe(true);
    expect(validateReceiptForChange(legacyReceipt, identity, key, DEFAULT_ENFORCEMENT_POLICY, validationTime).reasons).toContain("evidence_coverage_outdated");


    expect(receipt.policyHash).toBe(computePolicyHash());
    expect(verifyReceiptSignature(receipt, key)).toBe(true);
    expect(
      validateReceiptForChange(
        receipt,
        identity,
        key,
        DEFAULT_ENFORCEMENT_POLICY,
        validationTime,
      ),
    ).toEqual({
      valid: true,
      reasons: [],
    });
    expect(
      validateReceiptForChange(
        receipt,
        identity,
        key,
        {
          ...DEFAULT_ENFORCEMENT_POLICY,
          requireCriticalQuestionsPassed: false,
        },
        validationTime,
      ).reasons,
    ).toContain("policy_changed");
    expect(
      verifyReceiptSignature({ ...receipt, riskLevel: "high" }, key),
    ).toBe(false);

    const shortLivedPolicy = {
      ...DEFAULT_ENFORCEMENT_POLICY,
      receiptTtlMinutes: 60,
    };
    const shortLivedReceipt = issueVerificationReceipt(
      session,
      identity,
      key,
      {
        toolVersion: "0.0.0-test",
        createdAt: "2026-08-20T10:02:00.000Z",
        policy: shortLivedPolicy,
      },
    );
    expect(
      validateReceiptForChange(
        shortLivedReceipt,
        identity,
        key,
        shortLivedPolicy,
        new Date("2026-08-20T11:01:59.999Z"),
      ).valid,
    ).toBe(true);
    expect(
      validateReceiptForChange(
        shortLivedReceipt,
        identity,
        key,
        shortLivedPolicy,
        new Date("2026-08-20T11:02:00.000Z"),
      ).reasons,
    ).toContain("receipt_expired");

    await saveVerificationReceipt(repository, receipt);
    await expect(loadVerificationReceipt(repository)).resolves.toEqual(receipt);
    const receiptPath = git(repository, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/receipt.json",
    ]);
    const keyPath = join(
      git(repository, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]),
      "cruxcue",
      "signing-key",
    );
    if (process.platform !== "win32") {
      expect((await stat(receiptPath)).mode & 0o777).toBe(0o600);
      expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
    }

    await writeFile(
      sourcePath,
      "class UserService { void unstagedOnly() {} }\n",
    );
    const unstagedIdentity = await captureChangeIdentity(repository);
    expect(
      validateReceiptForChange(
        receipt,
        unstagedIdentity,
        key,
        DEFAULT_ENFORCEMENT_POLICY,
        validationTime,
      ).valid,
    ).toBe(true);

    git(repository, ["add", "."]);
    const changedIdentity = await captureChangeIdentity(repository);
    expect(
      validateReceiptForChange(
        receipt,
        changedIdentity,
        key,
        DEFAULT_ENFORCEMENT_POLICY,
        validationTime,
      ),
    ).toMatchObject({
      valid: false,
      reasons: expect.arrayContaining([
        "staged_tree_changed",
        "change_id_changed",
      ]),
    });
  });

  it("refuses to issue a receipt for a failed evaluation", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-no-receipt-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    await writeFile(join(repository, "file.txt"), "baseline\n");
    git(repository, ["add", "."]);
    git(repository, [
      "-c",
      "user.name=CruxCue",
      "-c",
      "user.email=dev@cruxcue.local",
      "commit",
      "-qm",
      "baseline",
    ]);
    const identity = await captureChangeIdentity(repository);
    const passingSession = {
      version: 1,
      identity,
      context: {
        version: 1,
        changeId: identity.changeId,
        risk: { level: "medium", reasons: ["Behavior changed."] },
        provider: "fake",
        model: "test-model",
        snippets: [
          {
            kind: "changed_symbol",
            file: "file.txt",
            lineStart: 1,
            lineEnd: 1,
            content: "baseline",
            contentHash: CONTENT_HASH,
            redactions: [],
          },
        ],
        excludedFiles: [],
        approximateBytes: 1,
        coverage: { version: 1, complete: true, omissions: [] },
      },
      question: {
        id: "question-1",
        type: "free_text",
        blocking: true,
        critical: false,
        knowledgeArea: "intent",
        question: "Why?",
        evidence: [
          {
            file: "file.txt",
            lineStart: 1,
            lineEnd: 1,
            contentHash: CONTENT_HASH,
          },
        ],
        requiredConcepts: ["intent"],
      },
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T10:00:00.000Z",
      evaluation: {
        evaluatedAt: "2026-08-20T10:01:00.000Z",
        result: {
          questionId: "question-1",
          passed: false,
          coveredConcepts: [],
          missingConcepts: ["intent"],
          feedback: "Incomplete.",
          hint: "Explain the intent.",
        },
      },
    } as const satisfies ActiveCheckSession;
    const key = Buffer.alloc(32, 1);
    expect(() =>
      issueVerificationReceipt(passingSession, identity, key, {
        toolVersion: "test",
      }),
    ).toThrow("passing answer evaluation is required");
  });
});
