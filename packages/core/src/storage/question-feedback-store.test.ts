import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ActiveCheckSession } from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import {
  listQuestionFeedbackEvents,
  reportQuestionIssue,
} from "./question-feedback-store";
import {
  listQuestionReplacementEvents,
  recordQuestionReplacement,
} from "./question-replacement-store";

const temporaryRepositories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("question feedback history", () => {
  it("records an invalid-question report against the exact staged change", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-feedback-"));
    temporaryRepositories.push(repository);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], {
      cwd: repository,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
    });
    await writeFile(join(repository, "Service.java"), "class Service {}\n");
    execFileSync("git", ["add", "."], { cwd: repository });
    const identity = await captureChangeIdentity(repository);
    const hash = `sha256:${"a".repeat(64)}`;
    const session: ActiveCheckSession = {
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
            file: "Service.java",
            symbol: "Service",
            lineStart: 1,
            lineEnd: 1,
            content: "class Service {}",
            contentHash: hash,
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
        knowledgeArea: "runtime_behavior",
        question: "What happens?",
        evidence: [
          {
            file: "Service.java",
            symbol: "Service",
            lineStart: 1,
            lineEnd: 1,
            contentHash: hash,
          },
        ],
        requiredConcepts: ["behavior"],
      },
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };

    const event = await reportQuestionIssue(
      repository,
      session,
      "ambiguous",
      "The question has two plausible interpretations.",
      new Date("2026-08-20T12:01:00.000Z"),
    );
    expect(event).toMatchObject({
      repositoryId: identity.repositoryId,
      changeId: identity.changeId,
      questionId: "question-1",
      reason: "ambiguous",
    });
    await expect(listQuestionFeedbackEvents(repository)).resolves.toEqual([
      event,
    ]);
    const replacement = {
      ...session.question,
      id: "question-2",
      question: "What changes at runtime?",
    };
    const replacementEvent = await recordQuestionReplacement(
      repository,
      session,
      replacement,
      event.eventId,
      new Date("2026-08-20T12:02:00.000Z"),
    );
    expect(replacementEvent).toMatchObject({
      originalQuestionId: "question-1",
      replacementQuestionId: "question-2",
      originalKnowledgeArea: "runtime_behavior",
      replacementKnowledgeArea: "runtime_behavior",
      feedbackEventId: event.eventId,
    });
    await expect(listQuestionReplacementEvents(repository)).resolves.toEqual([
      replacementEvent,
    ]);
  });
});
