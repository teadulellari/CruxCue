export { analyzeStagedChanges } from "./analyzer/staged-analysis";
export {
  suggestChangeSetGroups,
  type ChangeSetGroupSuggestion,
} from "./analyzer/change-groups";
export { configureJavaParserWasmPaths } from "./analyzer/java-parser";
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
} from "./ai/change-thesis";
export {
  continueToNextQuestion,
  evaluateUnderstandingAnswer,
  evaluateStructuredAnswer,
  recordAnswerAttempt,
  saveQuestionDraft,
  selectCheckQuestion,
  validateAnswerEvaluation,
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
  type QuestionRephraser,
} from "./ai/question-provider";
export {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  DEFAULT_OPENROUTER_MODEL,
  OPENROUTER_BASE_URL,
  OpenRouterProviderError,
  OpenRouterQuestionProvider,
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
export { captureChangeIdentity } from "./git/change-identity";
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
  ActiveCheckSessionSchema,
  ActiveCheckDraftSchema,
  AnswerSubmissionSchema,
  ActiveCheckQuestionRephraseSchema,
  ActiveCheckQuestionExplanationSchema,
  ChangeThesisSchema,
  ChangeBriefSchema,
  ReviewPlanSchema,
  WorkContextSchema,
  FreeTextQuestionSchema,
  type ActiveCheckSession,
  type ActiveCheckDraft,
  type ActiveCheckQuestionRephrase,
  type ActiveCheckQuestionExplanation,
  type AnswerEvaluation,
  type AnswerSubmission,
  type ChangeThesis,
  type ChangeBrief,
  type ReviewPlan,
  type WorkContext,
  type FreeTextQuestion,
  type LearningProfile,
  type LearningConceptId,
  type UnderstandingQuestion,
  type QuestionContextPackage,
  type SourceChange,
  type StagedAnalysisSnapshot,
  type VerificationReceipt,
  type UnderstandingEvidence,
} from "./domain/schemas";
export {
  buildLearningProfile,
  deleteLearningProfile,
  recordLearningAttempt,
  resetLearningConcept,
  setLearningAdaptationEnabled,
} from "./learning/learning-profile";
export {
  ActiveCheckNotFoundError,
  assertActiveCheckMatchesChange,
  loadActiveCheck,
  saveActiveCheck,
} from "./storage/active-check-store";
export {
  issueVerificationReceipt,
} from "./receipt/verification-receipt";
export {
  createUnderstandingEvidence,
  verifyUnderstandingEvidenceSignature,
} from "./receipt/understanding-evidence";
export { loadRepositoryPolicy } from "./receipt/repository-policy";
export { requiredBlockingQuestionsForRisk } from "./receipt/policy";
export {
  checkRemoteProviderConsent,
  saveRemoteProviderConsent,
} from "./privacy/remote-consent";
export { loadOrCreateSigningKey } from "./receipt/signing-key";
export { saveVerificationReceipt } from "./storage/receipt-store";
export {
  listUnderstandingEvidence,
  saveUnderstandingEvidence,
} from "./storage/understanding-evidence-store";
export {
  recordWorkflowCompleted,
  recordWorkflowStarted,
} from "./metrics/workflow-metrics";
export { reportQuestionIssue } from "./storage/question-feedback-store";
export { recordQuestionReplacement } from "./storage/question-replacement-store";
export {
  checkStagedReceiptStatus,
  checkReceiptStatusForAnalysis,
  checkWorkingTreeReceiptStatus,
  type ReceiptGateStatus,
} from "./gate/receipt-status";

export { workContextFromGoal } from "./ai/context-package";

export { assertQuestionSetQuality } from "./ai/question-quality";

export { BehaviorFindingSchema, type BehaviorFinding } from "./domain/schemas";
export type { QuestionQualityReviewer, QuestionSetCritique } from "./ai/question-quality";

export { prepareUnderstandingReview, type PreparationProgress, type PreparationStage } from "./ai/review-preparation";
export { withPreparationBudget, PreparationTimeoutError } from "./ai/preparation-budget";
