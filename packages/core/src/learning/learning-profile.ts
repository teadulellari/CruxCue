import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  ActiveCheckSessionSchema,
  LearningConceptIdSchema,
  LearningAttemptEventSchema,
  LearningProfileSchema,
  type ActiveCheckSession,
  type LearningAttemptEvent,
  type LearningConceptId,
  type LearningProfile,
} from "../domain/schemas";
import { resolveRepositoryIdentity } from "../git/change-identity";
import { runGit } from "../git/git-command";
import type { RecordedAnswerAttempt } from "../ai/answer-evaluator";
import { readVersionedJson, writeVersionedJson } from "../storage/versioned-json-store";

const RECORD_TYPE = "learning-attempt-event";
const PREFERENCES_RECORD_TYPE = "learning-preferences";

const CONCEPT_LABELS: Record<LearningConceptId, string> = {
  spring_proxy_interception: "Spring proxy interception",
  caching_invalidation: "Caching and invalidation",
  self_invocation_behavior: "Self-invocation behavior",
  transaction_boundaries: "Transaction boundaries",
  repository_database_effects: "Repository and database effects",
  validation_strategy: "Validation strategy",
  rollback_recovery: "Rollback and recovery",
  failure_behavior: "Failure behavior",
  runtime_flow: "Runtime flow",
  change_intent: "Change intent",
};

const LearningPreferencesSchema = z
  .object({
    version: z.literal(1),
    adaptationEnabled: z.boolean(),
    resetAfterByConcept: z.partialRecord(
      LearningConceptIdSchema,
      z.string().datetime({ offset: true }),
    ),
  })
  .strict();

type LearningPreferences = z.infer<typeof LearningPreferencesSchema>;

const DEFAULT_LEARNING_PREFERENCES: LearningPreferences = {
  version: 1,
  adaptationEnabled: true,
  resetAfterByConcept: {},
};

async function eventsDirectory(workingDirectory: string): Promise<string> {
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: workingDirectory },
  );
  return join(commonGitDirectory, "cruxcue", "learning-events");
}

async function preferencesPath(workingDirectory: string): Promise<string> {
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: workingDirectory },
  );
  return join(commonGitDirectory, "cruxcue", "learning-preferences.json");
}

export async function loadLearningPreferences(
  workingDirectory: string,
): Promise<LearningPreferences> {
  try {
    return await readVersionedJson(
      await preferencesPath(workingDirectory),
      PREFERENCES_RECORD_TYPE,
      LearningPreferencesSchema,
    );
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return DEFAULT_LEARNING_PREFERENCES;
    throw error;
  }
}

async function saveLearningPreferences(
  workingDirectory: string,
  preferences: LearningPreferences,
): Promise<void> {
  await writeVersionedJson(
    await preferencesPath(workingDirectory),
    PREFERENCES_RECORD_TYPE,
    LearningPreferencesSchema.parse(preferences),
  );
}

export async function setLearningAdaptationEnabled(
  workingDirectory: string,
  enabled: boolean,
): Promise<void> {
  const preferences = await loadLearningPreferences(workingDirectory);
  await saveLearningPreferences(workingDirectory, {
    ...preferences,
    adaptationEnabled: enabled,
  });
}

export async function resetLearningConcept(
  workingDirectory: string,
  conceptId: LearningConceptId,
  resetAt = new Date(),
): Promise<void> {
  const validatedConceptId = LearningConceptIdSchema.parse(conceptId);
  const preferences = await loadLearningPreferences(workingDirectory);
  await saveLearningPreferences(workingDirectory, {
    ...preferences,
    resetAfterByConcept: {
      ...preferences.resetAfterByConcept,
      [validatedConceptId]: resetAt.toISOString(),
    },
  });
}

export async function deleteLearningProfile(
  workingDirectory: string,
): Promise<void> {
  const directory = await eventsDirectory(workingDirectory);
  if (directory.split(/[\\/]/u).at(-1) !== "learning-events") {
    throw new Error("Refusing to delete an unexpected learning directory.");
  }
  await rm(directory, { recursive: true, force: true });
  await rm(await preferencesPath(workingDirectory), { force: true });
}

function stableConceptsForEvent(
  event: LearningAttemptEvent,
): readonly LearningConceptId[] {
  const concepts = event.concepts.flatMap((concept) => {
    const text = concept.toLowerCase().replaceAll("-", " ");
    if (/self invocation|same class|internal call/u.test(text)) {
      return ["self_invocation_behavior" as const];
    }
    if (/proxy|intercept|aop|aspectj/u.test(text)) {
      return ["spring_proxy_interception" as const];
    }
    if (/cache|invalidation|stale/u.test(text)) {
      return ["caching_invalidation" as const];
    }
    if (/transaction/u.test(text)) return ["transaction_boundaries" as const];
    if (/repository|database|persist|save|query/u.test(text)) {
      return ["repository_database_effects" as const];
    }
    if (/test|validat/u.test(text)) return ["validation_strategy" as const];
    if (/rollback|recover/u.test(text)) return ["rollback_recovery" as const];
    if (/failure|risk|exception/u.test(text)) return ["failure_behavior" as const];
    if (/intent|purpose/u.test(text)) return ["change_intent" as const];
    return [];
  });
  const fallback: Record<
    LearningAttemptEvent["knowledgeArea"],
    LearningConceptId
  > = {
    intent: "change_intent",
    runtime_behavior: "runtime_flow",
    dependencies_side_effects: "repository_database_effects",
    failure_risk: "failure_behavior",
    validation: "validation_strategy",
    rollback: "rollback_recovery",
  };
  const unique = [...new Set(concepts)];
  return (unique.length === 0 ? [fallback[event.knowledgeArea]] : unique).slice(
    0,
    2,
  );
}

export async function saveLearningAttempt(
  workingDirectory: string,
  event: LearningAttemptEvent,
): Promise<void> {
  const directory = await eventsDirectory(workingDirectory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeVersionedJson(
    join(directory, `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`),
    RECORD_TYPE,
    LearningAttemptEventSchema.parse(event),
  );
}

export async function recordLearningAttempt(
  workingDirectory: string,
  sessionBeforeAttempt: ActiveCheckSession,
  recorded: RecordedAnswerAttempt,
  occurredAt = new Date(),
): Promise<LearningAttemptEvent | undefined> {
  if (!(await loadLearningPreferences(workingDirectory)).adaptationEnabled) {
    return undefined;
  }
  const session = ActiveCheckSessionSchema.parse(sessionBeforeAttempt);
  const question = session.question;
  const attemptNumber =
    (recorded.session.attempts?.filter(
      (attempt) => attempt.result.questionId === question.id,
    ).length ?? 1);
  const event = LearningAttemptEventSchema.parse({
    version: 1,
    eventId: randomUUID(),
    repositoryId: session.identity.repositoryId,
    changeId: session.identity.changeId,
    questionId: question.id,
    question: question.question,
    knowledgeArea: question.knowledgeArea,
    concepts: question.requiredConcepts,
    missingConcepts: recorded.evaluation.missingConcepts,
    feedback: recorded.evaluation.feedback,
    passed: recorded.evaluation.passed,
    attemptNumber,
    ...(recorded.hintLevel === undefined
      ? {}
      : { hintLevel: recorded.hintLevel }),
    requiredRestatement: recorded.requiresRestatement,
    occurredAt: occurredAt.toISOString(),
  });
  await saveLearningAttempt(workingDirectory, event);
  return event;
}

export async function listLearningAttempts(
  workingDirectory: string,
): Promise<readonly LearningAttemptEvent[]> {
  const directory = await eventsDirectory(workingDirectory);
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return [];
    throw error;
  }
  return await Promise.all(
    entries
      .filter((entry) => entry.endsWith(".json"))
      .sort()
      .map(async (entry) =>
        await readVersionedJson(
          join(directory, entry),
          RECORD_TYPE,
          LearningAttemptEventSchema,
        ),
      ),
  );
}

export async function buildLearningProfile(
  workingDirectory: string,
  generatedAt = new Date(),
): Promise<LearningProfile> {
  const [{ repositoryId }, events, preferences] = await Promise.all([
    resolveRepositoryIdentity(workingDirectory),
    listLearningAttempts(workingDirectory),
    loadLearningPreferences(workingDirectory),
  ]);
  const concepts = new Map<
    LearningConceptId,
    {
      knowledgeArea: LearningAttemptEvent["knowledgeArea"];
      successes: number;
      failures: number;
      hints: number;
      last: string;
      changes: Set<string>;
      evidence: Array<{
        questionId: string;
        question?: string;
        changeId: string;
        passed: boolean;
        hintLevel?: 1 | 2 | 3;
        missingConcepts: string[];
        feedback?: string;
        occurredAt: string;
      }>;
    }
  >();
  for (const event of events) {
    for (const conceptId of stableConceptsForEvent(event)) {
      const resetAfter = preferences.resetAfterByConcept[conceptId];
      if (resetAfter !== undefined && event.occurredAt <= resetAfter) continue;
      const current = concepts.get(conceptId) ?? {
        knowledgeArea: event.knowledgeArea,
        successes: 0,
        failures: 0,
        hints: 0,
        last: event.occurredAt,
        changes: new Set<string>(),
        evidence: [],
      };
      if (event.passed) current.successes += 1;
      else current.failures += 1;
      if (event.hintLevel !== undefined) current.hints += 1;
      if (event.occurredAt > current.last) current.last = event.occurredAt;
      current.changes.add(event.changeId);
      current.evidence.push({
        questionId: event.questionId,
        ...(event.question === undefined ? {} : { question: event.question }),
        changeId: event.changeId,
        passed: event.passed,
        ...(event.hintLevel === undefined ? {} : { hintLevel: event.hintLevel }),
        missingConcepts: [...(event.missingConcepts ?? [])],
        ...(event.feedback === undefined ? {} : { feedback: event.feedback }),
        occurredAt: event.occurredAt,
      });
      concepts.set(conceptId, current);
    }
  }
  return LearningProfileSchema.parse({
    version: 1,
    repositoryId,
    generatedAt: generatedAt.toISOString(),
    totalAttempts: events.length,
    adaptationEnabled: preferences.adaptationEnabled,
    concepts: [...concepts]
      .map(([conceptId, state]) => {
        const attempts = state.successes + state.failures;
        const evidenceLevel =
          attempts < 3
            ? "limited"
            : state.successes > 0 && state.failures > 0
              ? "mixed"
              : "consistent";
        const outcome =
          state.successes >= 2 && state.failures === 0 && state.hints === 0
            ? "demonstrated"
            : state.failures > state.successes
              ? "needs_practice"
              : "developing";
        const reason =
          outcome === "demonstrated"
            ? "Demonstrated in at least two answers without misses or hints."
            : outcome === "needs_practice"
              ? "Missed answers currently outnumber passed answers."
              : "Evidence is still limited or mixed across answers.";
        return {
          concept: CONCEPT_LABELS[conceptId],
          conceptId,
          knowledgeArea: state.knowledgeArea,
          successfulAttempts: state.successes,
          failedAttempts: state.failures,
          hintsUsed: state.hints,
          lastEncounteredAt: state.last,
          evidenceLevel,
          outcome,
          changeCount: state.changes.size,
          reason,
          evidence: state.evidence.sort((left, right) =>
            right.occurredAt.localeCompare(left.occurredAt),
          ),
        };
      })
      .sort((left, right) =>
        left.outcome === right.outcome
          ? left.concept.localeCompare(right.concept)
          : left.outcome.localeCompare(right.outcome),
      ),
  });
}
