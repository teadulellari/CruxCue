import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import {
  ActiveCheckSessionSchema,
  QuestionReplacementEventSchema,
  UnderstandingQuestionSchema,
  type ActiveCheckSession,
  type QuestionReplacementEvent,
  type UnderstandingQuestion,
} from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import { runGit } from "../git/git-command";
import { assertActiveCheckMatchesChange } from "./active-check-store";
import { readVersionedJson, writeVersionedJson } from "./versioned-json-store";

const RECORD_TYPE = "question-replacement-event";

async function replacementDirectory(workingDirectory: string): Promise<string> {
  return await runGit(
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "cruxcue/question-replacements",
    ],
    { cwd: workingDirectory },
  );
}

export async function recordQuestionReplacement(
  workingDirectory: string,
  sessionBeforeReplacement: ActiveCheckSession,
  replacementQuestion: UnderstandingQuestion,
  feedbackEventId: string,
  occurredAt = new Date(),
): Promise<QuestionReplacementEvent> {
  const session = ActiveCheckSessionSchema.parse(sessionBeforeReplacement);
  const replacement = UnderstandingQuestionSchema.parse(replacementQuestion);
  const identity = await captureChangeIdentity(workingDirectory);
  assertActiveCheckMatchesChange(session, identity);
  const event = QuestionReplacementEventSchema.parse({
    version: 1,
    eventId: randomUUID(),
    repositoryId: identity.repositoryId,
    changeId: identity.changeId,
    questionSetId: session.questionSetId,
    originalQuestionId: session.question.id,
    replacementQuestionId: replacement.id,
    originalKnowledgeArea: session.question.knowledgeArea,
    replacementKnowledgeArea: replacement.knowledgeArea,
    feedbackEventId,
    occurredAt: occurredAt.toISOString(),
  });
  await writeVersionedJson(
    join(
      await replacementDirectory(identity.repositoryRoot),
      `${event.occurredAt.replaceAll(":", "-")}-${event.eventId}.json`,
    ),
    RECORD_TYPE,
    event,
  );
  return event;
}

export async function listQuestionReplacementEvents(
  workingDirectory: string,
): Promise<readonly QuestionReplacementEvent[]> {
  const directory = await replacementDirectory(workingDirectory);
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
          QuestionReplacementEventSchema,
        ),
      ),
  );
}
