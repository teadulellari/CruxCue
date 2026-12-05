import { createHmac, timingSafeEqual } from "node:crypto";

import {
  AnswerSubmissionSchema,
  UnderstandingEvidencePayloadSchema,
  UnderstandingEvidenceSchema,
  type ActiveCheckSession,
  type AnswerSubmission,
  type UnderstandingEvidence,
  type UnderstandingEvidencePayload,
  type VerificationReceipt,
} from "../domain/schemas";
import { assertActiveCheckMatchesChange } from "../storage/active-check-store";
import { verifyReceiptSignature } from "./verification-receipt";

const EVIDENCE_SIGNATURE_PREFIX = "cruxcue-understanding-evidence-v1";

function canonicalPayload(payload: UnderstandingEvidencePayload): string {
  return JSON.stringify(UnderstandingEvidencePayloadSchema.parse(payload));
}

export function signUnderstandingEvidencePayload(
  payload: UnderstandingEvidencePayload,
  signingKey: Uint8Array,
): `hmac-sha256:${string}` {
  return `hmac-sha256:${createHmac("sha256", signingKey)
    .update(EVIDENCE_SIGNATURE_PREFIX, "utf8")
    .update("\0", "utf8")
    .update(canonicalPayload(payload), "utf8")
    .digest("hex")}`;
}

function evidencePayload(
  evidence: UnderstandingEvidence,
): UnderstandingEvidencePayload {
  const { signature: _signature, ...payload } = evidence;
  return UnderstandingEvidencePayloadSchema.parse(payload);
}

export function verifyUnderstandingEvidenceSignature(
  evidence: UnderstandingEvidence,
  signingKey: Uint8Array,
): boolean {
  const validated = UnderstandingEvidenceSchema.parse(evidence);
  const expected = Buffer.from(
    signUnderstandingEvidencePayload(evidencePayload(validated), signingKey).slice(
      "hmac-sha256:".length,
    ),
    "hex",
  );
  const actual = Buffer.from(
    validated.signature.slice("hmac-sha256:".length),
    "hex",
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function submissionForQuestion(
  session: ActiveCheckSession,
  questionId: string,
  recorded: AnswerSubmission | undefined,
): AnswerSubmission | undefined {
  if (recorded !== undefined) return AnswerSubmissionSchema.parse(recorded);
  const draft = session.drafts?.find(
    (candidate) => candidate.questionId === questionId,
  );
  if (draft === undefined) return undefined;
  return AnswerSubmissionSchema.parse(
    draft.type === "free_text"
      ? { type: "free_text", answer: draft.answer }
      : { type: "structured", answerIds: draft.answerIds },
  );
}

export function createUnderstandingEvidence(
  session: ActiveCheckSession,
  receipt: VerificationReceipt,
  signingKey: Uint8Array,
  evidenceId = session.questionSetId,
): UnderstandingEvidence {
  assertActiveCheckMatchesChange(session, session.identity);
  if (!verifyReceiptSignature(receipt, signingKey)) {
    throw new Error("Cannot archive answers with an invalid receipt signature.");
  }
  if (
    receipt.repositoryId !== session.identity.repositoryId ||
    receipt.branch !== session.identity.branch ||
    receipt.baseCommitOid !== session.identity.baseCommitOid ||
    receipt.indexTreeOid !== session.identity.indexTreeOid ||
    receipt.changeId !== session.identity.changeId ||
    receipt.questionSetId !== session.questionSetId ||
    receipt.riskLevel !== session.context.risk.level
  ) {
    throw new Error("The receipt does not belong to this completed check.");
  }

  const questions = session.questions ?? [session.question];
  const successfulEvaluations = new Map(
    (session.questionEvaluations ?? [])
      .filter((candidate) => candidate.result.passed)
      .map((candidate) => [candidate.questionId, candidate]),
  );
  const answers = questions.flatMap((question) => {
      const candidate = successfulEvaluations.get(question.id);
      if (candidate === undefined) return [];
      const submission = submissionForQuestion(
        session,
        question.id,
        candidate.submission,
      );
      if (submission === undefined) {
        throw new Error(
          `The successful answer for question ${question.id} is unavailable. Answer it again before issuing a receipt.`,
        );
      }
      const attempts = (session.attempts ?? []).filter(
        (attempt) => attempt.result.questionId === question.id,
      );
      return {
        question,
        submission,
        evaluation: candidate.result,
        evaluatedAt: candidate.evaluatedAt,
        attemptCount: Math.max(1, attempts.length),
        hintLevelsUsed: [
          ...new Set(
            attempts.flatMap((attempt) =>
              attempt.hintLevel === undefined ? [] : [attempt.hintLevel],
            ),
          ),
        ].sort(),
        answerRevealed:
          session.questionExplanations?.some(
            (explanation) => explanation.questionId === question.id,
          ) ?? false,
      };
    });
  const blockingQuestionIds = new Set(
    questions.filter((question) => question.blocking).map((question) => question.id),
  );
  const archivedQuestionIds = new Set(
    answers.map((answer) => answer.question.id),
  );
  if (
    blockingQuestionIds.size === 0 ||
    [...blockingQuestionIds].some((questionId) => !archivedQuestionIds.has(questionId))
  ) {
    throw new Error("Every required successful answer must be available for archival.");
  }

  const payload = UnderstandingEvidencePayloadSchema.parse({
    version: 1,
    evidenceId,
    repositoryId: session.identity.repositoryId,
    branch: session.identity.branch,
    baseCommitOid: session.identity.baseCommitOid,
    indexTreeOid: session.identity.indexTreeOid,
    changeId: session.identity.changeId,
    questionSetId: session.questionSetId,
    provider: session.context.provider,
    model: session.context.model,
    riskLevel: session.context.risk.level,
    checkCreatedAt: session.createdAt,
    completedAt: receipt.createdAt,
    answers,
    receipt,
  });
  return UnderstandingEvidenceSchema.parse({
    ...payload,
    signature: signUnderstandingEvidencePayload(payload, signingKey),
  });
}
