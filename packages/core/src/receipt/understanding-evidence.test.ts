import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { recordAnswerAttempt } from "../ai/answer-evaluator";
import type { ActiveCheckSession } from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import {
  listUnderstandingEvidence,
  saveUnderstandingEvidence,
} from "../storage/understanding-evidence-store";
import { loadOrCreateSigningKey } from "./signing-key";
import {
  createUnderstandingEvidence,
  verifyUnderstandingEvidenceSignature,
} from "./understanding-evidence";
import { issueVerificationReceipt } from "./verification-receipt";

const repositories: string[] = [];
const CONTENT_HASH = `sha256:${"a".repeat(64)}`;

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("completed understanding evidence", () => {
  it("signs and preserves successful questions and answers by exact change", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-evidence-"));
    repositories.push(repository);
    git(repository, ["init", "-q", "--initial-branch=feature/saved-answers"]);
    await writeFile(join(repository, "service.ts"), "export const value = 1;\n");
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
    await writeFile(join(repository, "service.ts"), "export const value = 2;\n");
    git(repository, ["add", "."]);
    const identity = await captureChangeIdentity(repository);
    const question = {
      id: "question-1",
      type: "free_text" as const,
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior" as const,
      question: "What behavior changes?",
      evidence: [
        {
          file: "service.ts",
          lineStart: 1,
          lineEnd: 1,
          contentHash: CONTENT_HASH,
        },
      ],
      requiredConcepts: ["the exported value changes"],
    };
    const session: ActiveCheckSession = {
      version: 1,
      identity,
      context: {
        version: 1,
        changeId: identity.changeId,
        risk: { level: "medium", reasons: ["Runtime value changed."] },
        provider: "fake",
        model: "test-model",
        snippets: [
          {
            kind: "changed_region",
            file: "service.ts",
            lineStart: 1,
            lineEnd: 1,
            content: "export const value = 2;",
            contentHash: CONTENT_HASH,
            redactions: [],
          },
        ],
        excludedFiles: [],
        approximateBytes: 24,
        coverage: { version: 1, complete: true, omissions: [] },
      },
      question,
      questions: [question],
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-09-02T10:00:00.000Z",
    };
    const recorded = recordAnswerAttempt(
      session,
      {
        questionId: question.id,
        passed: true,
        coveredConcepts: [...question.requiredConcepts],
        missingConcepts: [],
        feedback: "The changed behavior is understood.",
      },
      "2026-09-02T10:01:00.000Z",
      {
        submission: {
          type: "free_text",
          answer: "Consumers now receive the value 2 instead of 1.",
        },
      },
    );
    const key = await loadOrCreateSigningKey(repository);
    const receipt = issueVerificationReceipt(
      recorded.session,
      identity,
      key,
      {
        toolVersion: "test",
        createdAt: "2026-09-02T10:01:01.000Z",
      },
    );
    const evidence = createUnderstandingEvidence(
      recorded.session,
      receipt,
      key,
      "f6dbf43b-7612-4a96-a416-b7ac2bc94529",
    );

    expect(evidence).toMatchObject({
      branch: "feature/saved-answers",
      changeId: identity.changeId,
      questionSetId: session.questionSetId,
      answers: [
        {
          question: { question: "What behavior changes?" },
          submission: {
            type: "free_text",
            answer: "Consumers now receive the value 2 instead of 1.",
          },
          evaluation: { passed: true },
        },
      ],
    });
    expect(verifyUnderstandingEvidenceSignature(evidence, key)).toBe(true);

    await saveUnderstandingEvidence(repository, evidence);
    await saveUnderstandingEvidence(repository, evidence);
    await expect(listUnderstandingEvidence(repository)).resolves.toEqual([
      evidence,
    ]);

    const tampered = {
      ...evidence,
      answers: [
        {
          ...evidence.answers[0]!,
          submission: { type: "free_text" as const, answer: "Different answer" },
        },
      ],
    };
    expect(verifyUnderstandingEvidenceSignature(tampered, key)).toBe(false);
    await expect(
      saveUnderstandingEvidence(repository, tampered),
    ).rejects.toThrow("already exists");
  });
});
