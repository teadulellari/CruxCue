import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ActiveCheckSession } from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import { withWorkingTreeCandidateIndex } from "../git/working-tree-candidate";
import { loadOrCreateSigningKey } from "../receipt/signing-key";
import { issueVerificationReceipt } from "../receipt/verification-receipt";
import { saveVerificationReceipt } from "../storage/receipt-store";
import {
  checkStagedReceiptStatus,
  checkWorkingTreeReceiptStatus,
  resolveGateWatchPaths,
} from "./receipt-status";
import { evaluateCommitGate } from "./commit-gate";

const temporaryRepositories: string[] = [];
const CONTENT_HASH = `sha256:${"e".repeat(64)}`;

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("staged receipt status", () => {
  it("binds an unstaged-change receipt to the exact later staged index", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-commit-all-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const sourcePath = join(repository, "UserService.java");
    await writeFile(sourcePath, "class UserService {}\n", "utf8");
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
    await writeFile(
      sourcePath,
      "class UserService { void getUser() {} }\n",
      "utf8",
    );

    const identity = await withWorkingTreeCandidateIndex(
      repository,
      async ({ environment }) =>
        await captureChangeIdentity(repository, { environment }),
    );
    const session: ActiveCheckSession = {
      version: 1,
      identity,
      context: {
        version: 1,
        changeId: identity.changeId,
        risk: { level: "low", reasons: ["Working-change fixture."] },
        provider: "fake",
        model: "test",
        snippets: [
          {
            kind: "changed_symbol",
            file: "UserService.java",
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
        id: "q-working",
        type: "free_text",
        blocking: true,
        critical: false,
        knowledgeArea: "runtime_behavior",
        question: "What happens?",
        evidence: [
          {
            file: "UserService.java",
            lineStart: 1,
            lineEnd: 1,
            contentHash: CONTENT_HASH,
          },
        ],
        requiredConcepts: ["behavior"],
      },
      questionSetId: "781e66f6-c01b-4ef3-a5e4-7374a62e7a19",
      createdAt: "2026-08-25T10:00:00.000Z",
      evaluation: {
        evaluatedAt: "2026-08-25T10:01:00.000Z",
        result: {
          questionId: "q-working",
          passed: true,
          coveredConcepts: ["behavior"],
          missingConcepts: [],
          feedback: "Complete.",
        },
      },
    };
    const key = await loadOrCreateSigningKey(repository);
    await saveVerificationReceipt(
      repository,
      issueVerificationReceipt(session, identity, key, {
        toolVersion: "test",
      }),
    );

    const hookDecision = await withWorkingTreeCandidateIndex(
      repository,
      async ({ environment }) => {
        const previous = Object.fromEntries(
          Object.keys(environment).map((name) => [name, process.env[name]]),
        );
        Object.assign(process.env, environment);
        try {
          return await evaluateCommitGate(repository);
        } finally {
          for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }
      },
    );
    expect(hookDecision).toMatchObject({
      allowed: true,
      via: "receipt",
      identity: { changeId: identity.changeId },
    });

    await expect(checkWorkingTreeReceiptStatus(repository)).resolves.toMatchObject({
      state: "valid",
      identity: { changeId: identity.changeId },
    });
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "not_required",
    });

    git(repository, ["add", "-A"]);
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "valid",
      identity: { changeId: identity.changeId },
    });

    await writeFile(
      sourcePath,
      "class UserService { void changedAgain() {} }\n",
      "utf8",
    );
    await expect(checkWorkingTreeReceiptStatus(repository)).rejects.toThrow(
      "both staged and unstaged edits: UserService.java",
    );
  });

  it("moves through missing, invalid, valid, and staged-change invalidation states", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-status-"));
    temporaryRepositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=main"]);
    const sourcePath = join(repository, "UserService.java");
    await writeFile(sourcePath, "class UserService {}\n", "utf8");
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
        model: "test",
        snippets: [
          {
            kind: "changed_symbol",
            file: "UserService.java",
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
        id: "q1",
        type: "free_text",
        blocking: true,
        critical: false,
        knowledgeArea: "runtime_behavior",
        question: "What happens?",
        evidence: [
          {
            file: "UserService.java",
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
          questionId: "q1",
          passed: true,
          coveredConcepts: ["behavior"],
          missingConcepts: [],
          feedback: "Complete.",
        },
      },
    };

    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "missing",
      reasons: ["missing_receipt"],
    });

    const noStoredKeyReceipt = issueVerificationReceipt(
      session,
      identity,
      Buffer.alloc(32, 7),
      { toolVersion: "test" },
    );
    await saveVerificationReceipt(repository, noStoredKeyReceipt);
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "invalid",
      reasons: ["missing_signing_key"],
    });

    const key = await loadOrCreateSigningKey(repository);
    const receipt = issueVerificationReceipt(session, identity, key, {
      toolVersion: "test",
    });
    await saveVerificationReceipt(repository, receipt);
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "valid",
      reasons: [],
    });
    const durations: number[] = [];
    for (let iteration = 0; iteration < 3; iteration += 1) {
      const started = performance.now();
      await checkStagedReceiptStatus(repository);
      durations.push(performance.now() - started);
    }
    durations.sort((left, right) => left - right);
    // This is a regression guard, not a microbenchmark. Leave enough headroom
    // for antivirus, filesystem, and parallel-test load on CI hosts.
    expect(durations[1]).toBeLessThan(15_000);

    await writeFile(
      join(repository, ".cruxcue.yml"),
      'version: 1\nprivacy:\n  ignoredPaths: ["target/**"]\n',
      "utf8",
    );
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "valid",
    });
    await writeFile(
      join(repository, ".cruxcue.yml"),
      "version: 1\nenforcement:\n  receiptTtlMinutes: 60\n",
      "utf8",
    );
    git(repository, ["add", ".cruxcue.yml"]);
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "invalid",
      reasons: expect.arrayContaining(["policy_changed"]),
    });
    git(repository, ["reset", "-q", "HEAD", "--", ".cruxcue.yml"]);
    await rm(join(repository, ".cruxcue.yml"), { force: true });
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "valid",
    });

    await saveVerificationReceipt(repository, {
      ...receipt,
      signature: `hmac-sha256:${"0".repeat(64)}`,
    });
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "invalid",
      reasons: ["invalid_signature"],
    });
    await saveVerificationReceipt(repository, receipt);

    await writeFile(sourcePath, "class UserService { void unstaged() {} }\n");
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "valid",
    });
    git(repository, ["add", "."]);
    await expect(checkStagedReceiptStatus(repository)).resolves.toMatchObject({
      state: "invalid",
      reasons: expect.arrayContaining([
        "staged_tree_changed",
        "change_id_changed",
      ]),
    });

    const watchPaths = await resolveGateWatchPaths(repository);
    expect(watchPaths.map((path) => basename(path))).toEqual(
      expect.arrayContaining([
        "index",
        "HEAD",
        "receipt.json",
        "signing-key",
        ".cruxcue.yml",
        "main",
      ]),
    );
  });
});
