import { z } from "zod";

const SHA_256_PATTERN = /^sha256:[0-9a-f]{64}$/;
const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export const Sha256DigestSchema = z
  .string()
  .regex(SHA_256_PATTERN, "Expected a sha256-prefixed lowercase digest");

export const GitObjectIdSchema = z
  .string()
  .regex(GIT_OBJECT_ID_PATTERN, "Expected a SHA-1 or SHA-256 Git object ID");

export const RiskLevelSchema = z.enum(["low", "medium", "high"]);

export const RiskReasonCodeSchema = z.enum([
  "no_staged_changes",
  "high_risk_path",
  "parser_incomplete",
  "security_boundary",
  "destructive_operation",
  "transaction_boundary",
  "concurrency_behavior",
  "public_api_contract",
  "infrastructure_configuration",
  "cache_behavior",
  "async_or_scheduled_behavior",
  "repository_operation",
  "spring_behavior",
  "java_behavior",
  "behavioral_source_change",
  "documentation_only",
  "unsupported_source",
]);

export type RiskReasonCode = z.infer<typeof RiskReasonCodeSchema>;

export const ChangeIdentitySchema = z
  .object({
    version: z.literal(1),
    repositoryId: Sha256DigestSchema,
    repositoryRoot: z.string().min(1),
    branch: z.string().min(1),
    baseCommitOid: GitObjectIdSchema,
    indexTreeOid: GitObjectIdSchema,
    changeId: Sha256DigestSchema,
  })
  .strict();

export type ChangeIdentity = z.infer<typeof ChangeIdentitySchema>;

export const EvidenceReferenceSchema = z
  .object({
    file: z.string().min(1),
    revision: z.enum(["before", "after"]).optional(),
    symbol: z.string().min(1).optional(),
    lineStart: z.number().int().positive(),
    lineEnd: z.number().int().positive(),
    contentHash: Sha256DigestSchema,
  })
  .strict()
  .refine((evidence) => evidence.lineEnd >= evidence.lineStart, {
    message: "lineEnd must be greater than or equal to lineStart",
    path: ["lineEnd"],
  });

export const QuestionKnowledgeAreaSchema = z.enum([
  "intent",
  "runtime_behavior",
  "dependencies_side_effects",
  "failure_risk",
  "validation",
  "rollback",
]);

export type EvidenceReference = z.infer<typeof EvidenceReferenceSchema>;

export const FreeTextQuestionSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("free_text"),
    blocking: z.boolean(),
    critical: z.boolean(),
    knowledgeArea: QuestionKnowledgeAreaSchema,
    reviewConceptId: z.string().min(1).optional(),
    question: z.string().min(1),
    evidence: z.array(EvidenceReferenceSchema).min(1),
    requiredConcepts: z.array(z.string().min(1)).min(1),
    confidence: z.number().min(0).max(1).optional(),
  })
  .strict();

export type FreeTextQuestion = z.infer<typeof FreeTextQuestionSchema>;

const QuestionOptionSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

export const SelectionQuestionSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("selection"),
    interaction: z.enum([
      "relevant_test_selection",
      "affected_component_selection",
      "rollback_location_selection",
    ]),
    blocking: z.boolean(),
    critical: z.boolean(),
    knowledgeArea: z.enum([
      "validation",
      "dependencies_side_effects",
      "rollback",
    ]),
    question: z.string().min(1),
    evidence: z.array(EvidenceReferenceSchema).min(1),
    requiredConcepts: z.array(z.string().min(1)).min(1),
    confidence: z.number().min(0).max(1).optional(),
    options: z.array(QuestionOptionSchema).min(2).max(12),
    correctOptionIds: z.array(z.string().min(1)).min(1),
    multiple: z.boolean(),
  })
  .strict()
  .superRefine((question, context) => {
    const optionIds = new Set(question.options.map((option) => option.id));
    if (optionIds.size !== question.options.length) {
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "Selection option IDs must be unique.",
      });
    }
    if (new Set(question.correctOptionIds).size !== question.correctOptionIds.length) {
      context.addIssue({
        code: "custom",
        path: ["correctOptionIds"],
        message: "Correct option IDs must be unique.",
      });
    }
    if (
      question.correctOptionIds.some((optionId) => !optionIds.has(optionId))
    ) {
      context.addIssue({
        code: "custom",
        path: ["correctOptionIds"],
        message: "Every correct option must exist in options.",
      });
    }
    if (!question.multiple && question.correctOptionIds.length !== 1) {
      context.addIssue({
        code: "custom",
        path: ["correctOptionIds"],
        message: "A single-selection question must have one correct option.",
      });
    }
  });

export const OrderingQuestionSchema = z
  .object({
    id: z.string().min(1),
    type: z.literal("ordering"),
    interaction: z.literal("runtime_step_ordering"),
    blocking: z.boolean(),
    critical: z.boolean(),
    knowledgeArea: z.literal("runtime_behavior"),
    question: z.string().min(1),
    evidence: z.array(EvidenceReferenceSchema).min(1),
    requiredConcepts: z.array(z.string().min(1)).min(1),
    confidence: z.number().min(0).max(1).optional(),
    steps: z.array(QuestionOptionSchema).min(3).max(8),
    correctOrder: z.array(z.string().min(1)).min(3).max(8),
  })
  .strict()
  .superRefine((question, context) => {
    const stepIds = question.steps.map((step) => step.id);
    if (
      question.correctOrder.length !== stepIds.length ||
      new Set(question.correctOrder).size !== stepIds.length ||
      question.correctOrder.some((stepId) => !stepIds.includes(stepId))
    ) {
      context.addIssue({
        code: "custom",
        path: ["correctOrder"],
        message: "correctOrder must contain every step exactly once.",
      });
    }
  });

export const UnderstandingQuestionSchema = z.discriminatedUnion("type", [
  FreeTextQuestionSchema,
  SelectionQuestionSchema,
  OrderingQuestionSchema,
]);

export type SelectionQuestion = z.infer<typeof SelectionQuestionSchema>;
export type OrderingQuestion = z.infer<typeof OrderingQuestionSchema>;
export type UnderstandingQuestion = z.infer<typeof UnderstandingQuestionSchema>;

export const RiskAssessmentSchema = z
  .object({
    level: RiskLevelSchema,
    reasons: z.array(z.string().min(1)).min(1),
    reasonCodes: z.array(RiskReasonCodeSchema).min(1).optional(),
  })
  .strict();

export type RiskAssessment = z.infer<typeof RiskAssessmentSchema>;

export const ContextRedactionSchema = z
  .object({
    type: z.enum([
      "private_key",
      "openrouter_api_key",
      "github_token",
      "aws_access_key",
      "assigned_secret",
    ]),
    count: z.number().int().positive(),
  })
  .strict();

export const QuestionContextSnippetSchema = z
  .object({
    kind: z.enum([
      "changed_symbol",
      "changed_region",
      "caller",
      "related_source",
      "relevant_test",
    ]),
    file: z.string().min(1),
    contextOnly: z.boolean().optional(),
    changeType: z.enum(["added", "deleted", "modified"]).optional(),
    revision: z.enum(["before", "after"]).optional(),
    symbol: z.string().min(1).optional(),
    lineStart: z.number().int().positive(),
    lineEnd: z.number().int().positive(),
    changedLines: z.array(z.lazy(() => LineRangeSchema)).optional(),
    content: z.string().min(1),
    contentHash: Sha256DigestSchema,
    redactions: z.array(ContextRedactionSchema),
  })
  .strict()
  .refine((snippet) => snippet.lineEnd >= snippet.lineStart, {
    message: "lineEnd must be greater than or equal to lineStart",
    path: ["lineEnd"],
  });

export const EvidenceCoverageSchema = z.object({
  version: z.literal(1),
  complete: z.boolean(),
  omissions: z.array(z.object({ file: z.string().min(1), reason: z.string().min(1) }).strict()),
}).strict().refine(value => value.complete === (value.omissions.length === 0), {
  message: "Complete coverage requires no omissions",
});

export const QuestionContextPackageSchema = z
  .object({
    version: z.literal(1),
    coverage: EvidenceCoverageSchema.optional(),
    changeId: Sha256DigestSchema,
    risk: RiskAssessmentSchema,
    provider: z.string().min(1),
    model: z.string().min(1),
    snippets: z.array(QuestionContextSnippetSchema).min(1),
    excludedFiles: z.array(z.string().min(1)),
    supportingLimitations: z.array(z.string()).optional(),
    approximateBytes: z.number().int().nonnegative(),
    changeMap: z.lazy(() => ChangeMapSchema).optional(),
    workContext: z.lazy(() => WorkContextSchema).optional(),
  })
  .strict();

export type QuestionContextPackage = z.infer<
  typeof QuestionContextPackageSchema
>;

export const ChangeThesisClaimSchema = z
  .object({
    summary: z.string().trim().min(1).max(1_000),
    evidence: z.array(EvidenceReferenceSchema).min(1).max(8),
    confidence: z.number().min(0).max(1),
    uncertainty: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const FindingAnswerabilitySchema = z.object({
  status: z.enum(["supported", "needs_context"]),
  reason: z.string().min(1).max(500),
  blockingUnknowns: z.array(z.string().min(1).max(300)).max(6),
}).strict();

export const BehaviorFindingSchema = z.object({
  id: z.string().min(1).max(100),
  behaviorKey: z.string().min(1).max(150),
  knowledgeArea: QuestionKnowledgeAreaSchema,
  summary: z.string().min(1).max(500),
  before: z.string().min(1).max(500),
  after: z.string().min(1).max(500),
  consequence: z.string().min(1).max(500),
  requiredConcept: z.string().min(1).max(200),
  impact: z.number().int().min(1).max(5),
  relevance: z.number().int().min(1).max(5),
  confidence: z.number().min(0).max(1),
  evidence: z.array(EvidenceReferenceSchema).min(1).max(8),
  unknowns: z.array(z.string().min(1).max(300)).max(6),
  // Optional only for reading checks created before scoped answerability existed.
  answerability: FindingAnswerabilitySchema.optional(),
}).strict();
export type BehaviorFinding = z.infer<typeof BehaviorFindingSchema>;

export const ChangeThesisSchema = z
  .object({
    version: z.literal(1),
    findings: z.array(BehaviorFindingSchema).max(12).optional(),
    problem: ChangeThesisClaimSchema,
    behavior: ChangeThesisClaimSchema,
    runtimeFlow: ChangeThesisClaimSchema,
    invariant: ChangeThesisClaimSchema,
    risk: ChangeThesisClaimSchema,
    validation: ChangeThesisClaimSchema,
    rollback: ChangeThesisClaimSchema,
  })
  .strict();

export type ChangeThesisClaim = z.infer<typeof ChangeThesisClaimSchema>;
export type ChangeThesis = z.infer<typeof ChangeThesisSchema>;

export const WorkContextSourceSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("pasted_text"),
      label: z.string().trim().min(1).max(200).optional(),
      content: z.string().trim().min(1).max(30_000),
      contentHash: Sha256DigestSchema,
      redactions: z.array(ContextRedactionSchema),
    })
    .strict(),
  z
    .object({
      type: z.literal("local_file"),
      path: z.string().trim().min(1).max(1_000),
      content: z.string().trim().min(1).max(30_000),
      contentHash: Sha256DigestSchema,
      redactions: z.array(ContextRedactionSchema),
    })
    .strict(),
  z
    .object({
      type: z.literal("external"),
      provider: z.string().trim().min(1).max(100),
      reference: z.string().trim().min(1).max(500),
      title: z.string().trim().min(1).max(300).optional(),
      content: z.string().trim().min(1).max(30_000),
      contentHash: Sha256DigestSchema,
      redactions: z.array(ContextRedactionSchema),
    })
    .strict(),
]);

export const WorkContextSchema = z
  .object({
    version: z.literal(1),
    goal: z.string().trim().min(1).max(1_000).optional(),
    goalRedactions: z.array(ContextRedactionSchema),
    sources: z.array(WorkContextSourceSchema).max(10),
  })
  .strict()
  .refine(
    (context) => context.goal !== undefined || context.sources.length > 0,
    "Work Context requires a goal or at least one source.",
  );

export type WorkContextSource = z.infer<typeof WorkContextSourceSchema>;
export type WorkContext = z.infer<typeof WorkContextSchema>;

export const ChangeBriefClaimSchema = z
  .object({
    summary: z.string().trim().min(1).max(1_000),
    evidence: z.array(EvidenceReferenceSchema).max(8),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export const ChangeBriefSchema = z
  .object({
    version: z.literal(1),
    goal: z
      .object({
        summary: z.string().trim().min(1).max(1_000),
        origin: z.enum(["provided", "inferred"]),
        evidence: z.array(EvidenceReferenceSchema).max(8),
        confidence: z.number().min(0).max(1),
      })
      .strict(),
    whatChanged: ChangeBriefClaimSchema,
    importantAreas: z.array(z.string().trim().min(1).max(100)).max(8),
    mainRisk: ChangeBriefClaimSchema,
    validation: ChangeBriefClaimSchema,
    unresolved: z.array(z.string().trim().min(1).max(500)).max(8),
  })
  .strict();

export type ChangeBriefClaim = z.infer<typeof ChangeBriefClaimSchema>;
export type ChangeBrief = z.infer<typeof ChangeBriefSchema>;

export const ReviewConceptSignalSchema = z.enum([
  "primary_behavior",
  "runtime_path",
  "security_boundary",
  "data_or_state_change",
  "public_contract",
  "configuration_or_infrastructure",
  "concurrency_or_background_work",
  "failure_impact",
  "validation_evidence",
  "validation_gap",
  "recovery_path",
  "analysis_uncertainty",
]);

export const ReviewConceptSchema = z
  .object({
    id: z.string().regex(/^review-[0-9a-f]{16}$/u),
    knowledgeArea: QuestionKnowledgeAreaSchema,
    summary: z.string().trim().min(1).max(1_000),
    finding: BehaviorFindingSchema.optional(),
    requiredConcept: z.string().trim().min(1).max(200),
    evidence: z.array(EvidenceReferenceSchema).min(1).max(8),
    importance: z.number().int().min(0).max(100),
    confidence: z.number().min(0).max(1),
    signals: z.array(ReviewConceptSignalSchema).min(1).max(6),
  })
  .strict();

export const ReviewPlanSchema = z
  .object({
    version: z.literal(1),
    changeId: Sha256DigestSchema,
    riskLevel: RiskLevelSchema,
    requiredQuestionCount: z.number().int().min(1).max(3),
    concepts: z.array(ReviewConceptSchema).min(1).max(3),
  })
  .strict()
  .refine(
    (plan) => plan.concepts.length === plan.requiredQuestionCount,
    {
      message: "Review Plan must contain exactly one concept per required question.",
      path: ["concepts"],
    },
  )
  .refine(
    (plan) => new Set(plan.concepts.map((concept) => concept.id)).size === plan.concepts.length,
    {
      message: "Review Plan concept IDs must be unique.",
      path: ["concepts"],
    },
  );

export type ReviewConceptSignal = z.infer<typeof ReviewConceptSignalSchema>;
export type ReviewConcept = z.infer<typeof ReviewConceptSchema>;
export type ReviewPlan = z.infer<typeof ReviewPlanSchema>;

export const AnswerEvaluationSchema = z
  .object({
    questionId: z.string().min(1),
    passed: z.boolean(),
    coveredConcepts: z.array(z.string().min(1)),
    missingConcepts: z.array(z.string().min(1)),
    feedback: z.string().min(1),
    hint: z.string().min(1).optional(),
  })
  .strict();

export type AnswerEvaluation = z.infer<typeof AnswerEvaluationSchema>;

export const AnswerSubmissionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("free_text"),
      answer: z.string().trim().min(1).max(20_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("structured"),
      answerIds: z.array(z.string().min(1)).min(1).max(12),
    })
    .strict(),
]);

export type AnswerSubmission = z.infer<typeof AnswerSubmissionSchema>;

export const ActiveCheckEvaluationSchema = z
  .object({
    evaluatedAt: z.string().datetime({ offset: true }),
    result: AnswerEvaluationSchema,
  })
  .strict();

export const ActiveCheckAttemptSchema = z
  .object({
    evaluatedAt: z.string().datetime({ offset: true }),
    result: AnswerEvaluationSchema,
    hintLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    requiresRestatement: z.boolean(),
  })
  .strict();

export const ActiveCheckQuestionEvaluationSchema = z
  .object({
    questionId: z.string().min(1),
    evaluatedAt: z.string().datetime({ offset: true }),
    result: AnswerEvaluationSchema,
    submission: AnswerSubmissionSchema.optional(),
  })
  .strict();

export const ActiveCheckDraftSchema = z.discriminatedUnion("type", [
  z
    .object({
      questionId: z.string().min(1),
      type: z.literal("free_text"),
      answer: z.string().max(20_000),
      updatedAt: z.string().datetime({ offset: true }),
    })
    .strict(),
  z
    .object({
      questionId: z.string().min(1),
      type: z.literal("structured"),
      answerIds: z.array(z.string().min(1)).max(12),
      updatedAt: z.string().datetime({ offset: true }),
    })
    .strict(),
]);

export type ActiveCheckDraft = z.infer<typeof ActiveCheckDraftSchema>;

export const ActiveCheckRevisionSchema = z
  .object({
    previousChangeId: Sha256DigestSchema,
    preservedQuestionIds: z.array(z.string().min(1)).max(10),
    regeneratedQuestionIds: z.array(z.string().min(1)).max(10),
    revisedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const ActiveCheckQuestionRephraseSchema = z
  .object({
    questionId: z.string().min(1),
    originalQuestion: z.string().trim().min(1),
    currentQuestion: z.string().trim().min(1),
    count: z.number().int().min(1).max(2),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const ActiveCheckQuestionExplanationSchema = z
  .object({
    questionId: z.string().min(1),
    explanation: z.string().trim().min(1).max(2_000),
    revealedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const ActiveCheckSessionSchema = z
  .object({
    version: z.literal(1),
    identity: ChangeIdentitySchema,
    context: QuestionContextPackageSchema,
    thesis: ChangeThesisSchema.optional(),
    changeBrief: ChangeBriefSchema.optional(),
    reviewPlan: ReviewPlanSchema.optional(),
    question: UnderstandingQuestionSchema,
    questions: z.array(UnderstandingQuestionSchema).min(1).max(10).optional(),
    questionStyleVersion: z.number().int().min(1).optional(),
    questionSetId: z.string().uuid(),
    createdAt: z.string().datetime({ offset: true }),
    replacementCount: z.number().int().min(0).max(1).optional(),
    evaluation: ActiveCheckEvaluationSchema.optional(),
    attempts: z.array(ActiveCheckAttemptSchema).max(100).optional(),
    questionEvaluations: z
      .array(ActiveCheckQuestionEvaluationSchema)
      .max(10)
      .optional(),
    drafts: z.array(ActiveCheckDraftSchema).max(10).optional(),
    questionRephrases: z
      .array(ActiveCheckQuestionRephraseSchema)
      .max(10)
      .optional(),
    questionExplanations: z
      .array(ActiveCheckQuestionExplanationSchema)
      .max(10)
      .optional(),
    revision: ActiveCheckRevisionSchema.optional(),
  })
  .strict()
  .refine(
    (session) => session.identity.changeId === session.context.changeId,
    {
      message: "Session identity and context must describe the same change",
      path: ["context", "changeId"],
    },
  )
  .refine(
    (session) =>
      session.reviewPlan === undefined ||
      session.reviewPlan.changeId === session.identity.changeId,
    {
      message: "Session Review Plan must describe the same change",
      path: ["reviewPlan", "changeId"],
    },
  )
  .refine(
    (session) => {
      if (session.reviewPlan === undefined) return true;
      const conceptIds = new Set(
        session.reviewPlan.concepts.map((concept) => concept.id),
      );
      return (session.questions ?? [session.question]).every(
        (question) =>
          question.type !== "free_text" ||
          (question.reviewConceptId !== undefined &&
            conceptIds.has(question.reviewConceptId)),
      );
    },
    {
      message: "Every open question must reference a concept in the Review Plan",
      path: ["questions"],
    },
  );

export type ActiveCheckSession = z.infer<typeof ActiveCheckSessionSchema>;
export type ActiveCheckQuestionRephrase = z.infer<
  typeof ActiveCheckQuestionRephraseSchema
>;
export type ActiveCheckQuestionExplanation = z.infer<
  typeof ActiveCheckQuestionExplanationSchema
>;

export const QuestionFeedbackReasonSchema = z.enum([
  "ambiguous",
  "incorrect",
  "not_relevant",
  "missing_context",
  "other",
]);

export const QuestionFeedbackEventSchema = z
  .object({
    version: z.literal(1),
    eventId: z.string().uuid(),
    repositoryId: Sha256DigestSchema,
    changeId: Sha256DigestSchema,
    questionSetId: z.string().uuid(),
    questionId: z.string().min(1),
    reason: QuestionFeedbackReasonSchema,
    detail: z.string().trim().min(1).max(1_000).optional(),
    occurredAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type QuestionFeedbackReason = z.infer<
  typeof QuestionFeedbackReasonSchema
>;
export type QuestionFeedbackEvent = z.infer<
  typeof QuestionFeedbackEventSchema
>;

export const QuestionReplacementEventSchema = z
  .object({
    version: z.literal(1),
    eventId: z.string().uuid(),
    repositoryId: Sha256DigestSchema,
    changeId: Sha256DigestSchema,
    questionSetId: z.string().uuid(),
    originalQuestionId: z.string().min(1),
    replacementQuestionId: z.string().min(1),
    originalKnowledgeArea: FreeTextQuestionSchema.shape.knowledgeArea,
    replacementKnowledgeArea: FreeTextQuestionSchema.shape.knowledgeArea,
    feedbackEventId: z.string().uuid(),
    occurredAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine(
    (event) => event.originalKnowledgeArea === event.replacementKnowledgeArea,
    {
      message: "A replacement must preserve the original knowledge area",
      path: ["replacementKnowledgeArea"],
    },
  );

export type QuestionReplacementEvent = z.infer<
  typeof QuestionReplacementEventSchema
>;

const verificationReceiptPayloadFields = {
  version: z.literal(1),
  evidenceCoverageVersion: z.literal(1).optional(),
  repositoryId: Sha256DigestSchema,
  branch: z.string().min(1),
  baseCommitOid: GitObjectIdSchema,
  indexTreeOid: GitObjectIdSchema,
  changeId: Sha256DigestSchema,
  policyHash: Sha256DigestSchema,
  riskLevel: RiskLevelSchema,
  questionSetId: z.string().uuid(),
  blockingQuestions: z.number().int().nonnegative(),
  passedQuestions: z.number().int().nonnegative(),
  criticalQuestionsPassed: z.boolean(),
  createdAt: z.string().datetime({ offset: true }),
  toolVersion: z.string().min(1),
};

export const VerificationReceiptPayloadSchema = z
  .object(verificationReceiptPayloadFields)
  .strict()
  .refine(
    (receipt) => receipt.passedQuestions <= receipt.blockingQuestions,
    {
      message: "passedQuestions cannot exceed blockingQuestions",
      path: ["passedQuestions"],
    },
  );

export type VerificationReceiptPayload = z.infer<
  typeof VerificationReceiptPayloadSchema
>;

export const VerificationReceiptSchema = z
  .object({
    ...verificationReceiptPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict()
  .refine(
    (receipt) => receipt.passedQuestions <= receipt.blockingQuestions,
    {
      message: "passedQuestions cannot exceed blockingQuestions",
      path: ["passedQuestions"],
    },
  );

export type VerificationReceipt = z.infer<typeof VerificationReceiptSchema>;

export const SuccessfulAnswerEvidenceSchema = z
  .object({
    question: UnderstandingQuestionSchema,
    submission: AnswerSubmissionSchema,
    evaluation: AnswerEvaluationSchema,
    evaluatedAt: z.string().datetime({ offset: true }),
    attemptCount: z.number().int().positive(),
    hintLevelsUsed: z
      .array(z.union([z.literal(1), z.literal(2), z.literal(3)]))
      .max(3),
    answerRevealed: z.boolean(),
  })
  .strict()
  .superRefine((entry, context) => {
    if (entry.evaluation.questionId !== entry.question.id) {
      context.addIssue({
        code: "custom",
        path: ["evaluation", "questionId"],
        message: "The evaluation must refer to the archived question.",
      });
    }
    if (!entry.evaluation.passed) {
      context.addIssue({
        code: "custom",
        path: ["evaluation", "passed"],
        message: "Only successful answers can be archived.",
      });
    }
    if (
      (entry.question.type === "free_text") !==
      (entry.submission.type === "free_text")
    ) {
      context.addIssue({
        code: "custom",
        path: ["submission", "type"],
        message: "The archived answer type must match the question type.",
      });
    }
  });

export type SuccessfulAnswerEvidence = z.infer<
  typeof SuccessfulAnswerEvidenceSchema
>;

const understandingEvidencePayloadFields = {
  version: z.literal(1),
  evidenceId: z.string().uuid(),
  repositoryId: Sha256DigestSchema,
  branch: z.string().min(1),
  baseCommitOid: GitObjectIdSchema,
  indexTreeOid: GitObjectIdSchema,
  changeId: Sha256DigestSchema,
  questionSetId: z.string().uuid(),
  provider: z.string().min(1),
  model: z.string().min(1),
  riskLevel: RiskLevelSchema,
  checkCreatedAt: z.string().datetime({ offset: true }),
  completedAt: z.string().datetime({ offset: true }),
  answers: z.array(SuccessfulAnswerEvidenceSchema).min(1).max(10),
  receipt: VerificationReceiptSchema,
};

function evidenceMatchesReceipt(value: {
  readonly repositoryId: string;
  readonly branch: string;
  readonly baseCommitOid: string;
  readonly indexTreeOid: string;
  readonly changeId: string;
  readonly questionSetId: string;
  readonly riskLevel: string;
  readonly receipt: VerificationReceipt;
}): boolean {
  return (
    value.repositoryId === value.receipt.repositoryId &&
    value.branch === value.receipt.branch &&
    value.baseCommitOid === value.receipt.baseCommitOid &&
    value.indexTreeOid === value.receipt.indexTreeOid &&
    value.changeId === value.receipt.changeId &&
    value.questionSetId === value.receipt.questionSetId &&
    value.riskLevel === value.receipt.riskLevel
  );
}

export const UnderstandingEvidencePayloadSchema = z
  .object(understandingEvidencePayloadFields)
  .strict()
  .refine(evidenceMatchesReceipt, {
    message: "Understanding evidence and receipt must describe the same check.",
    path: ["receipt"],
  });

export type UnderstandingEvidencePayload = z.infer<
  typeof UnderstandingEvidencePayloadSchema
>;

export const UnderstandingEvidenceSchema = z
  .object({
    ...understandingEvidencePayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict()
  .refine(evidenceMatchesReceipt, {
    message: "Understanding evidence and receipt must describe the same check.",
    path: ["receipt"],
  });

export type UnderstandingEvidence = z.infer<
  typeof UnderstandingEvidenceSchema
>;

const commitBypassAuthorizationPayloadFields = {
  version: z.literal(1),
  authorizationId: z.string().uuid(),
  repositoryId: Sha256DigestSchema,
  branch: z.string().min(1),
  baseCommitOid: GitObjectIdSchema,
  indexTreeOid: GitObjectIdSchema,
  changeId: Sha256DigestSchema,
  policyHash: Sha256DigestSchema,
  riskLevel: RiskLevelSchema,
  operation: z.literal("commit"),
  reason: z.string().trim().min(10).max(500),
  acknowledgedUnverifiedCommit: z.literal(true),
  createdAt: z.string().datetime({ offset: true }),
  expiresAt: z.string().datetime({ offset: true }),
};

export const CommitBypassAuthorizationPayloadSchema = z
  .object(commitBypassAuthorizationPayloadFields)
  .strict()
  .refine(
    (authorization) =>
      Date.parse(authorization.expiresAt) > Date.parse(authorization.createdAt),
    {
      message: "expiresAt must be later than createdAt",
      path: ["expiresAt"],
    },
  );

export type CommitBypassAuthorizationPayload = z.infer<
  typeof CommitBypassAuthorizationPayloadSchema
>;

export const CommitBypassAuthorizationSchema = z
  .object({
    ...commitBypassAuthorizationPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict()
  .refine(
    (authorization) =>
      Date.parse(authorization.expiresAt) > Date.parse(authorization.createdAt),
    {
      message: "expiresAt must be later than createdAt",
      path: ["expiresAt"],
    },
  );

export type CommitBypassAuthorization = z.infer<
  typeof CommitBypassAuthorizationSchema
>;

const bypassAuditEventPayloadFields = {
  version: z.literal(1),
  eventId: z.string().uuid(),
  outcome: z.enum(["consumed", "superseded"]),
  occurredAt: z.string().datetime({ offset: true }),
  authorization: CommitBypassAuthorizationSchema,
  replacementAuthorizationId: z.string().uuid().optional(),
};

export const BypassAuditEventPayloadSchema = z
  .object(bypassAuditEventPayloadFields)
  .strict();

export type BypassAuditEventPayload = z.infer<
  typeof BypassAuditEventPayloadSchema
>;

export const BypassAuditEventSchema = z
  .object({
    ...bypassAuditEventPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict();

export type BypassAuditEvent = z.infer<typeof BypassAuditEventSchema>;

const policySkipEventPayloadFields = {
  version: z.literal(1),
  eventId: z.string().uuid(),
  repositoryId: Sha256DigestSchema,
  branch: z.string().min(1),
  baseCommitOid: GitObjectIdSchema,
  indexTreeOid: GitObjectIdSchema,
  changeId: Sha256DigestSchema,
  policyHash: Sha256DigestSchema,
  riskLevel: z.literal("low"),
  reasonCodes: z.array(RiskReasonCodeSchema).min(1),
  reasons: z.array(z.string().min(1)).min(1),
  operation: z.literal("commit"),
  occurredAt: z.string().datetime({ offset: true }),
};

export const PolicySkipEventPayloadSchema = z
  .object(policySkipEventPayloadFields)
  .strict();

export type PolicySkipEventPayload = z.infer<
  typeof PolicySkipEventPayloadSchema
>;

export const PolicySkipEventSchema = z
  .object({
    ...policySkipEventPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict();

export type PolicySkipEvent = z.infer<typeof PolicySkipEventSchema>;

export const PushRefUpdateSchema = z
  .object({
    localRef: z.string().min(1),
    localOid: GitObjectIdSchema,
    remoteRef: z.string().min(1),
    remoteOid: GitObjectIdSchema,
    deletion: z.boolean(),
  })
  .strict();

export type PushRefUpdate = z.infer<typeof PushRefUpdateSchema>;

export const OutgoingCommitSchema = z
  .object({
    oid: GitObjectIdSchema,
    firstParentOid: GitObjectIdSchema,
    treeOid: GitObjectIdSchema,
    changeId: Sha256DigestSchema,
    localRefs: z.array(z.string().min(1)).min(1),
  })
  .strict();

export type OutgoingCommit = z.infer<typeof OutgoingCommitSchema>;

export const OutgoingPushSnapshotSchema = z
  .object({
    version: z.literal(1),
    repositoryId: Sha256DigestSchema,
    remote: z.string().min(1),
    updates: z.array(PushRefUpdateSchema).min(1),
    commits: z.array(OutgoingCommitSchema),
    outgoingCommitSetHash: Sha256DigestSchema,
    capturedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type OutgoingPushSnapshot = z.infer<typeof OutgoingPushSnapshotSchema>;

const pushBypassAuthorizationPayloadFields = {
  version: z.literal(1),
  authorizationId: z.string().uuid(),
  repositoryId: Sha256DigestSchema,
  outgoingCommitSetHash: Sha256DigestSchema,
  policyHash: Sha256DigestSchema,
  riskLevel: RiskLevelSchema,
  operation: z.literal("push"),
  reason: z.string().trim().min(10).max(500),
  acknowledgedUnverifiedPush: z.literal(true),
  createdAt: z.string().datetime({ offset: true }),
  expiresAt: z.string().datetime({ offset: true }),
};

export const PushBypassAuthorizationPayloadSchema = z
  .object(pushBypassAuthorizationPayloadFields)
  .strict()
  .refine(
    (authorization) =>
      Date.parse(authorization.expiresAt) > Date.parse(authorization.createdAt),
    { message: "expiresAt must be later than createdAt", path: ["expiresAt"] },
  );

export type PushBypassAuthorizationPayload = z.infer<
  typeof PushBypassAuthorizationPayloadSchema
>;

export const PushBypassAuthorizationSchema = z
  .object({
    ...pushBypassAuthorizationPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict();

export type PushBypassAuthorization = z.infer<
  typeof PushBypassAuthorizationSchema
>;

const pushBypassAuditEventPayloadFields = {
  version: z.literal(1),
  eventId: z.string().uuid(),
  outcome: z.enum(["consumed", "superseded"]),
  occurredAt: z.string().datetime({ offset: true }),
  authorization: PushBypassAuthorizationSchema,
  replacementAuthorizationId: z.string().uuid().optional(),
};

export const PushBypassAuditEventPayloadSchema = z
  .object(pushBypassAuditEventPayloadFields)
  .strict();

export type PushBypassAuditEventPayload = z.infer<
  typeof PushBypassAuditEventPayloadSchema
>;

export const PushBypassAuditEventSchema = z
  .object({
    ...pushBypassAuditEventPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict();

export type PushBypassAuditEvent = z.infer<
  typeof PushBypassAuditEventSchema
>;

const branchSynthesisPayloadFields = {
  version: z.literal(1),
  synthesisId: z.string().uuid(),
  repositoryId: Sha256DigestSchema,
  outgoingCommitSetHash: Sha256DigestSchema,
  policyHash: Sha256DigestSchema,
  intent: z.string().trim().min(10).max(2_000),
  runtimeBehavior: z.string().trim().min(10).max(2_000),
  failureRisk: z.string().trim().min(10).max(2_000),
  rollback: z.string().trim().min(10).max(2_000),
  validation: z.string().trim().min(10).max(2_000),
  createdAt: z.string().datetime({ offset: true }),
};

export const BranchSynthesisPayloadSchema = z
  .object(branchSynthesisPayloadFields)
  .strict();

export type BranchSynthesisPayload = z.infer<
  typeof BranchSynthesisPayloadSchema
>;

export const BranchSynthesisSchema = z
  .object({
    ...branchSynthesisPayloadFields,
    signature: z
      .string()
      .regex(
        /^hmac-sha256:[0-9a-f]{64}$/,
        "Expected an hmac-sha256-prefixed lowercase signature",
      ),
  })
  .strict();

export type BranchSynthesis = z.infer<typeof BranchSynthesisSchema>;

export const LearningAttemptEventSchema = z
  .object({
    version: z.literal(1),
    eventId: z.string().uuid(),
    repositoryId: Sha256DigestSchema,
    changeId: Sha256DigestSchema,
    questionId: z.string().min(1),
    question: z.string().min(1).optional(),
    knowledgeArea: z.enum([
      "intent",
      "runtime_behavior",
      "dependencies_side_effects",
      "failure_risk",
      "validation",
      "rollback",
    ]),
    concepts: z.array(z.string().min(1)).min(1),
    missingConcepts: z.array(z.string().min(1)).optional(),
    feedback: z.string().min(1).optional(),
    passed: z.boolean(),
    attemptNumber: z.number().int().positive(),
    hintLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    requiredRestatement: z.boolean(),
    occurredAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type LearningAttemptEvent = z.infer<typeof LearningAttemptEventSchema>;

export const LearningConceptIdSchema = z.enum([
  "spring_proxy_interception",
  "caching_invalidation",
  "self_invocation_behavior",
  "transaction_boundaries",
  "repository_database_effects",
  "validation_strategy",
  "rollback_recovery",
  "failure_behavior",
  "runtime_flow",
  "change_intent",
]);
export type LearningConceptId = z.infer<typeof LearningConceptIdSchema>;

export const LearningConceptEvidenceSchema = z
  .object({
    questionId: z.string().min(1),
    question: z.string().min(1).optional(),
    changeId: Sha256DigestSchema,
    passed: z.boolean(),
    hintLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
    missingConcepts: z.array(z.string().min(1)),
    feedback: z.string().min(1).optional(),
    occurredAt: z.string().datetime({ offset: true }),
  })
  .strict();

export const LearningProfileConceptSchema = z
  .object({
    concept: z.string().min(1),
    conceptId: LearningConceptIdSchema,
    knowledgeArea: LearningAttemptEventSchema.shape.knowledgeArea,
    successfulAttempts: z.number().int().nonnegative(),
    failedAttempts: z.number().int().nonnegative(),
    hintsUsed: z.number().int().nonnegative(),
    lastEncounteredAt: z.string().datetime({ offset: true }),
    evidenceLevel: z.enum(["limited", "mixed", "consistent"]),
    outcome: z.enum(["demonstrated", "developing", "needs_practice"]),
    changeCount: z.number().int().nonnegative(),
    reason: z.string().min(1),
    evidence: z.array(LearningConceptEvidenceSchema),
  })
  .strict();

export const LearningProfileSchema = z
  .object({
    version: z.literal(1),
    repositoryId: Sha256DigestSchema,
    generatedAt: z.string().datetime({ offset: true }),
    totalAttempts: z.number().int().nonnegative(),
    adaptationEnabled: z.boolean(),
    concepts: z.array(LearningProfileConceptSchema),
  })
  .strict();

export type LearningProfileConcept = z.infer<
  typeof LearningProfileConceptSchema
>;
export type LearningProfile = z.infer<typeof LearningProfileSchema>;

export const LineRangeSchema = z
  .object({
    start: z.number().int().positive(),
    end: z.number().int().positive(),
  })
  .strict()
  .refine((range) => range.end >= range.start, {
    message: "end must be greater than or equal to start",
    path: ["end"],
  });

export const JavaSymbolChangeSchema = z
  .object({
    file: z.string().min(1),
    className: z.string().min(1),
    classKind: z.enum(["class", "interface", "enum", "record"]),
    symbolName: z.string().min(1),
    symbolKind: z.enum(["method", "constructor", "type"]),
    lineStart: z.number().int().positive(),
    lineEnd: z.number().int().positive(),
    changedLines: z.array(LineRangeSchema).min(1),
    annotations: z.array(z.string().min(1)),
    implementedInterfaces: z.array(z.string().min(1)),
    injectedDependencies: z.array(
      z
        .object({
          name: z.string().min(1),
          type: z.string().min(1),
          injection: z.enum(["constructor", "field"]),
        })
        .strict(),
    ),
    directCalls: z.array(
      z
        .object({
          receiver: z.string().min(1).optional(),
          method: z.string().min(1),
          expression: z.string().min(1),
        })
        .strict(),
    ),
    configurationKeys: z.array(z.string().min(1)),
    repositoryOperations: z.array(
      z
        .object({
          repository: z.string().min(1),
          method: z.string().min(1),
          kind: z.enum(["read", "write", "delete", "other"]),
        })
        .strict(),
    ),
    springStereotype: z
      .enum([
        "RestController",
        "Controller",
        "Service",
        "Repository",
        "Component",
        "Configuration",
      ])
      .optional(),
    source: z.string().min(1),
    parserHasError: z.boolean(),
  })
  .strict();

export type JavaSymbolChange = z.infer<typeof JavaSymbolChangeSchema>;

export const SourceChangeSchema = z
  .object({
    file: z.string().min(1),
    contextOnly: z.boolean().optional(),
    changeType: z.enum(["added", "deleted", "modified"]).optional(),
    revision: z.enum(["before", "after"]).optional(),
    language: z.string().min(1),
    symbol: z.string().min(1).optional(),
    symbolKind: z.string().min(1).optional(),
    lineStart: z.number().int().positive(),
    lineEnd: z.number().int().positive(),
    changedLines: z.array(LineRangeSchema).min(1),
    source: z.string().min(1),
    analyzer: z.enum(["universal", "java"]),
    confidence: z.enum(["exact", "syntactic", "heuristic"]),
  })
  .strict()
  .refine((change) => change.lineEnd >= change.lineStart, {
    message: "lineEnd must be greater than or equal to lineStart",
    path: ["lineEnd"],
  });

export type SourceChange = z.infer<typeof SourceChangeSchema>;

export const RelevantTestSchema = z
  .object({
    file: z.string().min(1),
    relatedClass: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

export const ChangeMapCallSchema = z
  .object({
    caller: z.string().min(1),
    callee: z.string().min(1),
    file: z.string().min(1),
    lineStart: z.number().int().positive(),
    confidence: z.literal("lexical"),
  })
  .strict();

export const ChangeMapDependencySchema = z
  .object({
    owner: z.string().min(1),
    name: z.string().min(1),
    type: z.string().min(1),
    injection: z.enum(["constructor", "field"]),
  })
  .strict();

export const ChangeMapSideEffectSchema = z
  .object({
    owner: z.string().min(1),
    kind: z.enum([
      "database_read",
      "database_write",
      "database_delete",
      "cache_read",
      "cache_write",
      "cache_evict",
      "external_call",
      "event_publish",
      "background_execution",
    ]),
    detail: z.string().min(1),
  })
  .strict();

export const ChangeMapSchema = z
  .object({
    version: z.literal(1),
    entryPoints: z.array(z.string().min(1)),
    callers: z.array(ChangeMapCallSchema),
    callees: z.array(ChangeMapCallSchema),
    dependencies: z.array(ChangeMapDependencySchema),
    sideEffects: z.array(ChangeMapSideEffectSchema),
    transactions: z.array(z.string().min(1)),
    cacheInteractions: z.array(z.string().min(1)),
    configurationKeys: z.array(z.string().min(1)),
    rollbackLocations: z.array(z.string().min(1)),
    unknowns: z.array(z.string().min(1)),
  })
  .strict();

export type ChangeMap = z.infer<typeof ChangeMapSchema>;

export const StagedAnalysisSnapshotSchema = z
  .object({
    version: z.literal(1),
    coverage: EvidenceCoverageSchema.optional(),
    identity: ChangeIdentitySchema,
    changedFiles: z.array(z.string().min(1)),
    javaChanges: z.array(JavaSymbolChangeSchema),
    sourceChanges: z.array(SourceChangeSchema).default([]),
    relevantTests: z.array(RelevantTestSchema),
    changeMap: ChangeMapSchema,
    risk: RiskAssessmentSchema,
  })
  .strict();

export type StagedAnalysisSnapshot = z.infer<
  typeof StagedAnalysisSnapshotSchema
>;
