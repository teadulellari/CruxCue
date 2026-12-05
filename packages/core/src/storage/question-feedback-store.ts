import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  ActiveCheckSessionSchema,
  QuestionFeedbackEventSchema,
  QuestionFeedbackReasonSchema,
  type ActiveCheckSession,
  type QuestionFeedbackEvent,
  type QuestionFeedbackReason,
} from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import { runGit } from "../git/git-command";
import { assertActiveCheckMatchesChange } from "./active-check-store";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const QUESTION_FEEDBACK_RECORD_TYPE = "question-feedback-event";

async function feedbackDirectory(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/question-feedback",
    ],
    { cwd: workingDirectory },
  );
}

export async function reportQuestionIssue(
  workingDirectory: string,
  session: ActiveCheckSession,
  reason: QuestionFeedbackReason,
  detail?: string,
  occurredAt = new Date(),
): Promise<QuestionFeedbackEvent> {
  const validatedSession = ActiveCheckSessionSchema.parse(session);
  const identity = await captureChangeIdentity(workingDirectory);
  assertActiveCheckMatchesChange(validatedSession, identity);
  const event = QuestionFeedbackEventSchema.parse({
    version: 1,
    eventId: randomUUID(),
    repositoryId: identity.repositoryId,
    changeId: identity.changeId,
    questionSetId: validatedSession.questionSetId,
    questionId: validatedSession.question.id,
    reason: QuestionFeedbackReasonSchema.parse(reason),
    ...(detail === undefined || detail.trim().length === 0
      ? {}
      : { detail: detail.trim() }),
    occurredAt: occurredAt.toISOString(),
  });
  const directory = await feedbackDirectory(identity.repositoryRoot);
  const path = join(
    directory,
    `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`,
  );
  await writeVersionedJson(
    path,
    QUESTION_FEEDBACK_RECORD_TYPE,
    event,
  );
  return event;
}

export async function listQuestionFeedbackEvents(
  workingDirectory: string,
): Promise<readonly QuestionFeedbackEvent[]> {
  const directory = await feedbackDirectory(workingDirectory);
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
          QUESTION_FEEDBACK_RECORD_TYPE,
          QuestionFeedbackEventSchema,
        ),
      ),
  );
}
