import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ActiveCheckSession } from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import {
  buildWorkflowFrictionMetrics,
  recordWorkflowCompleted,
  recordWorkflowStarted,
} from "./workflow-metrics";

const repositories: string[] = [];

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map((repository) =>
      rm(repository, { recursive: true, force: true }),
    ),
  );
});

describe("workflow friction metrics", () => {
  it("tracks local unlock duration and main-view completion without telemetry", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-metrics-"));
    repositories.push(repository);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], {
      cwd: repository,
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
        question: "What changes at runtime?",
        evidence: [
          {
            file: "Service.java",
            lineStart: 1,
            lineEnd: 1,
            contentHash: hash,
          },
        ],
        requiredConcepts: ["runtime flow"],
      },
      questionSetId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      createdAt: "2026-08-20T12:00:00.000Z",
    };

    await recordWorkflowStarted(repository, session, "vscode");
    await recordWorkflowCompleted(
      repository,
      session,
      "vscode",
      true,
      new Date("2026-08-20T12:00:45.000Z"),
    );

    await expect(buildWorkflowFrictionMetrics(repository)).resolves.toMatchObject({
      startedChecks: 1,
      completedChecks: 1,
      medianTimeToUnlockSeconds: 45,
      invalidQuestionReports: 0,
      questionReplacementRate: 0,
      bypassRate: 0,
      completedInMainViewRate: 1,
    });
  });
});
