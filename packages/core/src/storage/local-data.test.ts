import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveRepositoryIdentity } from "../git/change-identity";
import {
  buildLearningProfile,
  saveLearningAttempt,
} from "../learning/learning-profile";
import { deleteLocalData, exportLocalData } from "./local-data";

const repositories: string[] = [];

afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("local data controls", () => {
  it("exports JSON records without signing material and deletes repository-local state", async () => {
    const repository = await mkdtemp(join(tmpdir(), "cruxcue-data-"));
    repositories.push(repository);
    execFileSync("git", ["init", "-q", "--initial-branch=main"], {
      cwd: repository,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
    });
    const { repositoryId } = await resolveRepositoryIdentity(repository);
    await saveLearningAttempt(repository, {
      version: 1,
      eventId: "e7cf6aa5-5537-4b44-b19b-d70a44176f46",
      repositoryId,
      changeId: `sha256:${"b".repeat(64)}`,
      questionId: "q1",
      knowledgeArea: "validation",
      concepts: ["identify the relevant test"],
      passed: true,
      attemptNumber: 1,
      requiredRestatement: false,
      occurredAt: "2026-08-20T12:00:00.000Z",
    });

    const exported = await exportLocalData(repository);
    expect(exported.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: expect.stringContaining("learning-events/"),
        }),
      ]),
    );
    expect(exported.records.some((record) => record.path.includes("signing-key"))).toBe(
      false,
    );

    await deleteLocalData(repository);
    await expect(buildLearningProfile(repository)).resolves.toMatchObject({
      totalAttempts: 0,
      concepts: [],
    });
  });
});
