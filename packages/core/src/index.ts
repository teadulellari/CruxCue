export { PRODUCT_INFO, type ProductInfo } from "./product";

export {
  AnswerEvaluationSchema,
  AnswerSubmissionSchema,
  ActiveCheckDraftSchema,
  ActiveCheckEvaluationSchema,
  ActiveCheckRevisionSchema,
  ActiveCheckQuestionRephraseSchema,
  ActiveCheckQuestionExplanationSchema,
  ActiveCheckSessionSchema,
  BranchSynthesisPayloadSchema,
  BranchSynthesisSchema,
  BypassAuditEventPayloadSchema,
  BypassAuditEventSchema,
  ChangeMapCallSchema,
  ChangeMapDependencySchema,
  ChangeMapSchema,
  ChangeBriefClaimSchema,
  ChangeBriefSchema,
  ChangeThesisClaimSchema,
  ChangeThesisSchema,
  ChangeMapSideEffectSchema,
  ChangeIdentitySchema,
  CommitBypassAuthorizationPayloadSchema,
  CommitBypassAuthorizationSchema,
  ContextRedactionSchema,
  EvidenceReferenceSchema,
  FreeTextQuestionSchema,
  GitObjectIdSchema,
  JavaSymbolChangeSchema,
  LearningAttemptEventSchema,
  LearningConceptEvidenceSchema,
  LearningConceptIdSchema,
  LearningProfileConceptSchema,
  LearningProfileSchema,
  LineRangeSchema,
  OrderingQuestionSchema,
  OutgoingCommitSchema,
  OutgoingPushSnapshotSchema,
  PolicySkipEventPayloadSchema,
  PolicySkipEventSchema,
  PushBypassAuditEventPayloadSchema,
  PushBypassAuditEventSchema,
  PushBypassAuthorizationPayloadSchema,
  PushBypassAuthorizationSchema,
  PushRefUpdateSchema,
  QuestionContextPackageSchema,
  QuestionContextSnippetSchema,
  QuestionKnowledgeAreaSchema,
  QuestionFeedbackEventSchema,
  QuestionFeedbackReasonSchema,
  QuestionReplacementEventSchema,
  RelevantTestSchema,
  RiskLevelSchema,
  RiskReasonCodeSchema,
  RiskAssessmentSchema,
  ReviewConceptSchema,
  ReviewConceptSignalSchema,
  ReviewPlanSchema,
  Sha256DigestSchema,
  SelectionQuestionSchema,
  SourceChangeSchema,
  StagedAnalysisSnapshotSchema,
  VerificationReceiptSchema,
  VerificationReceiptPayloadSchema,
  UnderstandingQuestionSchema,
  SuccessfulAnswerEvidenceSchema,
  UnderstandingEvidencePayloadSchema,
  UnderstandingEvidenceSchema,
  WorkContextSchema,
  WorkContextSourceSchema,
  type AnswerEvaluation,
  type AnswerSubmission,
  type ActiveCheckDraft,
  type ActiveCheckSession,
  type ActiveCheckQuestionRephrase,
  type ActiveCheckQuestionExplanation,
  type BranchSynthesis,
  type BranchSynthesisPayload,
  type BypassAuditEvent,
  type BypassAuditEventPayload,
  type ChangeMap,
  type ChangeBrief,
  type ChangeBriefClaim,
  type ChangeThesis,
  type ChangeThesisClaim,
  type ChangeIdentity,
  type CommitBypassAuthorization,
  type CommitBypassAuthorizationPayload,
  type FreeTextQuestion,
  type EvidenceReference,
  type JavaSymbolChange,
  type LearningAttemptEvent,
  type LearningConceptId,
  type LearningProfile,
  type LearningProfileConcept,
  type OrderingQuestion,
  type OutgoingCommit,
  type OutgoingPushSnapshot,
  type PolicySkipEvent,
  type PolicySkipEventPayload,
  type PushBypassAuditEvent,
  type PushBypassAuditEventPayload,
  type PushBypassAuthorization,
  type PushBypassAuthorizationPayload,
  type PushRefUpdate,
  type QuestionContextPackage,
  type QuestionFeedbackEvent,
  type QuestionFeedbackReason,
  type QuestionReplacementEvent,
  type RiskReasonCode,
  type RiskAssessment,
  type ReviewConcept,
  type ReviewConceptSignal,
  type ReviewPlan,
  type SelectionQuestion,
  type SourceChange,
  type StagedAnalysisSnapshot,
  type VerificationReceipt,
  type VerificationReceiptPayload,
  type UnderstandingQuestion,
  type SuccessfulAnswerEvidence,
  type UnderstandingEvidence,
  type UnderstandingEvidencePayload,
  type WorkContext,
  type WorkContextSource,
} from "./domain/schemas";
export {
  captureChangeIdentity,
  computeChangeId,
  resolveRepositoryIdentity,
} from "./git/change-identity";
export {
  commitSelectedWorkingTreeRegions,
  commitSelectedWorkingTreeChangeSet,
  inspectWorkingTreeChangeScope,
  listWorkingTreeChangeRegions,
  withSelectedWorkingTreeRegionCandidateIndex,
  withSelectedWorkingTreeCandidateIndex,
  withWorkingTreeCandidateIndex,
  type WorkingTreeChangeRegion,
  type WorkingTreeChangeScope,
  type WorkingTreeCandidateIndex,
} from "./git/working-tree-candidate";
export { readBaseFile, readIndexedFile } from "./git/staged-files";
export {
  parsePrePushProtocol,
  resolveOutgoingPush,
} from "./git/outgoing-push";
export {
  prepareCommitReverification,
  removeCommitReverificationWorktree,
  type PreparedCommitReverification,
} from "./git/reverify-commit";
export { GitCommandError } from "./git/git-command";
export { analyzeStagedChanges } from "./analyzer/staged-analysis";
export {
  suggestChangeSetGroups,
  type ChangeSetGroupSuggestion,
} from "./analyzer/change-groups";
export { buildQuestionContextPackage } from "./ai/context-package";
export {
  explainUnderstandingQuestion,
  recordQuestionExplanation,
  type QuestionExplainer,
} from "./ai/question-explanation";
export { buildChangeBrief } from "./ai/change-brief";
export { buildReviewPlan } from "./ai/review-plan";
export {
  buildWorkContext,
  type WorkContextInput,
  type WorkContextSourceInput,
} from "./ai/work-context";
export {
  generateChangeThesis,
  validateGroundedChangeThesis,
  type ChangeThesisProvider,
} from "./ai/change-thesis";
export {
  continueToNextQuestion,
  evaluateUnderstandingAnswer,
  evaluateStructuredAnswer,
  recordAnswerAttempt,
  saveQuestionDraft,
  selectCheckQuestion,
  validateAnswerEvaluation,
  type AnswerEvaluator,
  type RecordedAnswerAttempt,
} from "./ai/answer-evaluator";
export {
  generateUnderstandingQuestion,
  generateUnderstandingQuestionSet,
  ensureQuestionSetMeetsBlockingTarget,
  applyQuestionRephrase,
  rephraseUnderstandingQuestion,
  restoreOriginalQuestionWording,
  CURRENT_QUESTION_STYLE_VERSION,
  MINIMUM_BLOCKING_QUESTION_CONFIDENCE,
  MAXIMUM_QUESTION_REPHRASES,
  questionCoveragePlan,
  validateGroundedQuestion,
  type QuestionGenerationGuidance,
  type QuestionProvider,
  type QuestionRephraser,
} from "./ai/question-provider";
export {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  DEFAULT_OPENROUTER_MODEL,
  OPENROUTER_BASE_URL,
  OpenRouterProviderError,
  OpenRouterQuestionProvider,
  type OpenRouterProviderErrorCode,
} from "./ai/openrouter-question-provider";
export {
  createAiProvider,
  isAiProviderId,
  type AiProvider,
  type AiProviderId,
  type AiProviderOptions,
} from "./ai/ai-provider";
export {
  checkCodexAvailability,
  CodexProviderError,
  CodexQuestionProvider,
  DEFAULT_CODEX_EXECUTABLE,
  DEFAULT_CODEX_MODEL,
  type CodexProviderErrorCode,
  type CodexQuestionProviderOptions,
  type CodexRunner,
  type CodexStructuredRequest,
} from "./ai/codex-question-provider";
export { redactSecrets } from "./privacy/redaction";
export {
  checkRemoteProviderConsent,
  computePayloadProfileHash,
  computePrivacyPolicyHash,
  loadRemoteProviderConsent,
  RemoteProviderConsentNotFoundError,
  RemoteProviderConsentSchema,
  saveRemoteProviderConsent,
  type RemoteProviderConsent,
  type RemoteProviderConsentStatus,
} from "./privacy/remote-consent";
export {
  ActiveCheckNotFoundError,
  assertActiveCheckMatchesChange,
  loadActiveCheck,
  saveActiveCheck,
} from "./storage/active-check-store";
export {
  computePolicyHash,
  DEFAULT_ENFORCEMENT_POLICY,
  EnforcementPolicySchema,
  requiredBlockingQuestionsForRisk,
  type EnforcementPolicy,
} from "./receipt/policy";
export {
  isIgnoredRepositoryPath,
  initializeRepositoryPolicyFile,
  loadRepositoryPolicy,
  REPOSITORY_POLICY_FILE,
  CRUXCUE_IGNORE_FILE,
  RepositoryPolicyError,
  type RepositoryPolicy,
  type InitializeRepositoryPolicyResult,
} from "./receipt/repository-policy";
export {
  SigningKeyNotFoundError,
  loadOrCreateSigningKey,
  loadSigningKey,
} from "./receipt/signing-key";
export {
  issueVerificationReceipt,
  signReceiptPayload,
  validateReceiptForChange,
  verifyReceiptSignature,
  type IssueReceiptOptions,
  type ReceiptValidationResult,
} from "./receipt/verification-receipt";
export {
  createUnderstandingEvidence,
  signUnderstandingEvidencePayload,
  verifyUnderstandingEvidenceSignature,
} from "./receipt/understanding-evidence";
export {
  VerificationReceiptNotFoundError,
  listVerificationReceipts,
  loadVerificationReceipt,
  saveVerificationReceipt,
} from "./storage/receipt-store";
export {
  listUnderstandingEvidence,
  saveUnderstandingEvidence,
} from "./storage/understanding-evidence-store";
export {
  inspectPreCommitHook,
  installPreCommitHook,
  resolvePreCommitHookPath,
  uninstallPreCommitHook,
  type HookManager,
  type InstallPreCommitHookOptions,
  type PreCommitHookInstallResult,
  type PreCommitHookStatus,
  type PreCommitHookUninstallResult,
} from "./hooks/pre-commit";
export {
  inspectPrePushHook,
  installPrePushHook,
  uninstallPrePushHook,
  type PrePushHookInstallResult,
} from "./hooks/pre-push";
export {
  checkReceiptStatusForAnalysis,
  checkStagedReceiptStatus,
  resolveGateWatchPaths,
  type PolicySkipGateStatus,
  type ReceiptGateStatus,
} from "./gate/receipt-status";
export {
  createPolicySkipEvent,
  signPolicySkipEvent,
  verifyPolicySkipEventSignature,
} from "./gate/policy-skip";
export {
  listPolicySkipEvents,
  savePolicySkipEvent,
} from "./storage/policy-skip-store";
export {
  createBypassAuditEvent,
  createCommitBypassAuthorization,
  DEFAULT_BYPASS_TTL_MS,
  signCommitBypassAuthorization,
  validateCommitBypassForChange,
  verifyBypassAuditEventSignature,
  verifyCommitBypassSignature,
  type BypassValidationResult,
  type CreateCommitBypassOptions,
} from "./bypass/commit-bypass";
export {
  createPushBypassAuditEvent,
  createPushBypassAuthorization,
  signPushBypassAuthorization,
  validatePushBypass,
  verifyPushBypassAuditEventSignature,
  verifyPushBypassSignature,
} from "./bypass/push-bypass";
export {
  CommitBypassNotFoundError,
  consumeCommitBypassAuthorization,
  listBypassAuditEvents,
  loadCommitBypassAuthorization,
  replaceCommitBypassAuthorization,
  saveCommitBypassAuthorization,
} from "./storage/bypass-store";
export {
  consumePushBypassAuthorization,
  listPushBypassAuditEvents,
  loadPushBypassAuthorization,
  PushBypassNotFoundError,
  replacePushBypassAuthorization,
} from "./storage/push-bypass-store";
export {
  diagnoseLocalStateFailure,
  LocalStateCorruptionError,
  LocalStateLockTimeoutError,
  readVersionedJson,
  withLocalStateLock,
  writePrivateFileAtomically,
  writeVersionedJson,
  type LocalStateLockOptions,
  type LocalStateFailureDiagnostic,
  type LocalStateFailureKind,
  type VersionedJsonOptions,
} from "./storage/versioned-json-store";
export {
  listQuestionFeedbackEvents,
  reportQuestionIssue,
} from "./storage/question-feedback-store";
export {
  listQuestionReplacementEvents,
  recordQuestionReplacement,
} from "./storage/question-replacement-store";
export {
  loadPendingPush,
  PendingPushNotFoundError,
  savePendingPush,
} from "./storage/pending-push-store";
export {
  evaluatePushGate,
  type PushGateDecision,
  type UnverifiedOutgoingCommit,
  type VerifiedOutgoingCommit,
} from "./gate/push-gate";
export {
  createBranchSynthesis,
  validateBranchSynthesis,
} from "./gate/branch-synthesis";
export {
  BranchSynthesisNotFoundError,
  loadBranchSynthesis,
  saveBranchSynthesis,
} from "./storage/branch-synthesis-store";
export {
  deleteLocalData,
  exportLocalData,
  type LocalDataExport,
  type LocalDataExportRecord,
} from "./storage/local-data";
export {
  buildLearningProfile,
  deleteLearningProfile,
  listLearningAttempts,
  loadLearningPreferences,
  recordLearningAttempt,
  resetLearningConcept,
  saveLearningAttempt,
  setLearningAdaptationEnabled,
} from "./learning/learning-profile";
export {
  buildWorkflowFrictionMetrics,
  recordWorkflowCompleted,
  recordWorkflowStarted,
  type WorkflowFrictionMetrics,
} from "./metrics/workflow-metrics";
export {
  evaluateCommitGate,
  type BlockedCommitGateDecision,
  type BypassCommitGateDecision,
  type CommitGateDecision,
  type PolicySkipCommitGateDecision,
  type ReceiptCommitGateDecision,
} from "./gate/commit-gate";

export { resolveRepositoryRoot, resolveSelectedRepository } from "./git/repository-target";

export { workContextFromGoal } from "./ai/context-package";

export { assertQuestionSetQuality } from "./ai/question-quality";

export { BehaviorFindingSchema, type BehaviorFinding } from "./domain/schemas";
export type { QuestionQualityReviewer, QuestionSetCritique } from "./ai/question-quality";

export { prepareUnderstandingReview, type PreparationProgress, type PreparationStage } from "./ai/review-preparation";
export { withPreparationBudget, PreparationTimeoutError } from "./ai/preparation-budget";
