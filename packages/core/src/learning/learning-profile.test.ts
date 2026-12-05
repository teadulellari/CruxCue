import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveRepositoryIdentity } from "../git/change-identity";
import {
  buildLearningProfile,
  deleteLearningProfile,
  resetLearningConcept,
  saveLearningAttempt,
  setLearningAdaptationEnabled,
} from "./learning-profile";

const repositories: string[] = [];
const HASH = `sha256:${"a".repeat(64)}`;

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("Learning Profile", () => {
  it("groups model phrases into broad concepts with honest evidence levels", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-learning-"));
    repositories.push(repository);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], {
      cwd: repository,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
    });
    const { repositoryId } = await resolveRepositoryIdentity(repository);
    const events = [
      {
        eventId: "e7cf6aa5-5537-4b44-b19b-d70a44176f41",
        concept: "trace controller to service",
        knowledgeArea: "runtime_behavior" as const,
        passed: true,
        hintLevel: undefined,
      },
      {
        eventId: "e7cf6aa5-5537-4b44-b19b-d70a44176f42",
        concept: "follow the runtime call path",
        knowledgeArea: "runtime_behavior" as const,
        passed: true,
        hintLevel: undefined,
      },
      {
        eventId: "e7cf6aa5-5537-4b44-b19b-d70a44176f43",
        concept: "explain transaction rollback",
        knowledgeArea: "rollback" as const,
        passed: false,
        hintLevel: 2 as const,
      },
    ];
    for (const [index, event] of events.entries()) {
      await saveLearningAttempt(repository, {
        version: 1,
        eventId: event.eventId,
        repositoryId,
        changeId: HASH,
        questionId: `q-${index}`,
        knowledgeArea: event.knowledgeArea,
        concepts: [event.concept],
        passed: event.passed,
        attemptNumber: 1,
        ...(event.hintLevel === undefined ? {} : { hintLevel: event.hintLevel }),
        requiredRestatement: false,
        occurredAt: `2026-08-20T12:0${index}:00.000Z`,
      });
    }

    const profile = await buildLearningProfile(
      repository,
      new Date("2026-08-20T13:00:00.000Z"),
    );
    expect(profile.totalAttempts).toBe(3);
    expect(profile.concepts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          concept: "Runtime flow",
          knowledgeArea: "runtime_behavior",
          outcome: "demonstrated",
          evidenceLevel: "limited",
          successfulAttempts: 2,
        }),
        expect.objectContaining({
          concept: "Transaction boundaries",
          knowledgeArea: "rollback",
          outcome: "needs_practice",
          evidenceLevel: "limited",
          failedAttempts: 1,
          hintsUsed: 1,
        }),
      ]),
    );

    await resetLearningConcept(
      repository,
      "runtime_flow",
      new Date("2026-08-20T13:01:00.000Z"),
    );
    const reset = await buildLearningProfile(repository);
    expect(reset.concepts.map((concept) => concept.conceptId)).not.toContain(
      "runtime_flow",
    );
    expect(reset.concepts.map((concept) => concept.conceptId)).toContain(
      "transaction_boundaries",
    );

    await setLearningAdaptationEnabled(repository, false);
    expect(await buildLearningProfile(repository)).toMatchObject({
      adaptationEnabled: false,
    });

    await deleteLearningProfile(repository);
    expect(await buildLearningProfile(repository)).toMatchObject({
      adaptationEnabled: true,
      totalAttempts: 0,
      concepts: [],
    });
  });
});
