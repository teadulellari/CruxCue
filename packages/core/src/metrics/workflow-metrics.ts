import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  ActiveCheckSessionSchema,
  Sha256DigestSchema,
  type ActiveCheckSession,
} from "../domain/schemas";
import { runGit } from "../git/git-command";
import { listBypassAuditEvents } from "../storage/bypass-store";
import { listPushBypassAuditEvents } from "../storage/push-bypass-store";
import { listQuestionFeedbackEvents } from "../storage/question-feedback-store";
import { listQuestionReplacementEvents } from "../storage/question-replacement-store";
import { readVersionedJson, writeVersionedJson } from "../storage/versioned-json-store";

const RECORD_TYPE = "workflow-metric-event";

const WorkflowMetricEventSchema = z
  .object({
    version: z.literal(1),
    eventId: z.string().uuid(),
    repositoryId: Sha256DigestSchema,
    changeId: Sha256DigestSchema,
    questionSetId: z.string().uuid(),
    event: z.enum(["check_started", "check_completed"]),
    source: z.enum(["vscode", "cli"]),
    completedInMainView: z.boolean().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    occurredAt: z.string().datetime({ offset: true }),
  })
  .strict();

type WorkflowMetricEvent = z.infer<typeof WorkflowMetricEventSchema>;

export interface WorkflowFrictionMetrics {
  readonly startedChecks: number;
  readonly completedChecks: number;
  readonly medianTimeToUnlockSeconds: number | null;
  readonly invalidQuestionReports: number;
  readonly questionReplacementRate: number;
  readonly bypassRate: number;
  readonly completedInMainViewRate: number;
}

async function metricsDirectory(workingDirectory: string): Promise<string> {
  const commonGitDirectory = await runGit(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: workingDirectory },
  );
  return join(commonGitDirectory, "cruxcue", "workflow-metrics");
}

async function saveMetricEvent(
  workingDirectory: string,
  event: WorkflowMetricEvent,
): Promise<void> {
  await writeVersionedJson(
    join(
      await metricsDirectory(workingDirectory),
      `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`,
    ),
    RECORD_TYPE,
    WorkflowMetricEventSchema.parse(event),
  );
}

export async function recordWorkflowStarted(
  workingDirectory: string,
  session: ActiveCheckSession,
  source: "vscode" | "cli",
): Promise<void> {
  const validated = ActiveCheckSessionSchema.parse(session);
  await saveMetricEvent(workingDirectory, {
    version: 1,
    eventId: randomUUID(),
    repositoryId: validated.identity.repositoryId,
    changeId: validated.identity.changeId,
    questionSetId: validated.questionSetId,
    event: "check_started",
    source,
    occurredAt: validated.createdAt,
  });
}

export async function recordWorkflowCompleted(
  workingDirectory: string,
  session: ActiveCheckSession,
  source: "vscode" | "cli",
  completedInMainView: boolean,
  completedAt = new Date(),
): Promise<void> {
  const validated = ActiveCheckSessionSchema.parse(session);
  await saveMetricEvent(workingDirectory, {
    version: 1,
    eventId: randomUUID(),
    repositoryId: validated.identity.repositoryId,
    changeId: validated.identity.changeId,
    questionSetId: validated.questionSetId,
    event: "check_completed",
    source,
    completedInMainView,
    durationMs: Math.max(0, completedAt.getTime() - Date.parse(validated.createdAt)),
    occurredAt: completedAt.toISOString(),
  });
}

async function listWorkflowMetricEvents(
  workingDirectory: string,
): Promise<readonly WorkflowMetricEvent[]> {
  const directory = await metricsDirectory(workingDirectory);
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return [];
    throw error;
  }
  return await Promise.all(
    files
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) =>
        readVersionedJson(
          join(directory, file),
          RECORD_TYPE,
          WorkflowMetricEventSchema,
        ),
      ),
  );
}

function rate(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : Number((numerator / denominator).toFixed(3));
}

export async function buildWorkflowFrictionMetrics(
  workingDirectory: string,
): Promise<WorkflowFrictionMetrics> {
  const [events, reports, replacements, commitBypasses, pushBypasses] =
    await Promise.all([
      listWorkflowMetricEvents(workingDirectory),
      listQuestionFeedbackEvents(workingDirectory),
      listQuestionReplacementEvents(workingDirectory),
      listBypassAuditEvents(workingDirectory),
      listPushBypassAuditEvents(workingDirectory),
    ]);
  const startedChecks = new Set(
    events
      .filter((event) => event.event === "check_started")
      .map((event) => event.questionSetId),
  ).size;
  const completions = [
    ...new Map(
      events
        .filter((event) => event.event === "check_completed")
        .map((event) => [event.questionSetId, event] as const),
    ).values(),
  ];
  const durations = completions
    .flatMap((event) =>
      event.durationMs === undefined ? [] : [event.durationMs / 1_000],
    )
    .sort((left, right) => left - right);
  const middle = Math.floor(durations.length / 2);
  const median =
    durations.length === 0
      ? null
      : durations.length % 2 === 0
        ? Number(((durations[middle - 1]! + durations[middle]!) / 2).toFixed(1))
        : Number(durations[middle]!.toFixed(1));
  const bypasses =
    commitBypasses.filter((event) => event.outcome === "consumed").length +
    pushBypasses.filter((event) => event.outcome === "consumed").length;
  return {
    startedChecks,
    completedChecks: completions.length,
    medianTimeToUnlockSeconds: median,
    invalidQuestionReports: reports.length,
    questionReplacementRate: rate(replacements.length, startedChecks),
    bypassRate: rate(bypasses, startedChecks),
    completedInMainViewRate: rate(
      completions.filter((event) => event.completedInMainView === true).length,
      completions.length,
    ),
  };
}
