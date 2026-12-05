import { basename } from "node:path";
import { selectedRepository, repositoryConfiguration } from "./repository-context";
import { randomBytes, randomUUID } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import * as vscode from "vscode";

import type {
  ActiveCheckSession,
  AnswerEvaluation,
  AnswerSubmission,
  ChangeBrief,
  ChangeThesis,
  LearningConceptId,
  LearningProfile,
  UnderstandingQuestion,
  QuestionContextPackage,
  ReceiptGateStatus,
  StagedAnalysisSnapshot,
  VerificationReceipt,
  WorkingTreeCandidateIndex,
  WorkingTreeChangeRegion,
  ChangeSetGroupSuggestion,
} from "@cruxcue/core/workflow";
import { PRODUCT_INFO } from "@cruxcue/core/product";
import {
  API_KEY_SECRET,
  DEFAULT_OPENROUTER_FALLBACK_MODELS,
  DEFAULT_OPENROUTER_MODEL,
  configuredAiProvider,
  configuredProviderTimeoutMs,
  configuredCodexExecutablePath,
  configuredProviderAccess,
  createConfiguredProvider,
} from "./check-preparation";

type WorkflowApi = typeof import("@cruxcue/core/workflow");
type WorkflowPhase =
  | "loading"
  | "preview"
  | "question"
  | "question_passed"
  | "failed"
  | "passed"
  | "verified";

interface AiSettingsViewState {
  readonly provider: "openrouter" | "codex";
  readonly openrouterModel: string;
  readonly codexModel: string;
  readonly codexExecutablePath: string;
  readonly providerTimeoutMs: number;
  readonly automaticFallback: boolean;
  readonly openrouterFallbackModels: readonly string[];
  readonly openrouterConnected: boolean;
  readonly codexConnected: boolean;
  readonly openrouterDetail: string;
  readonly codexDetail: string;
}

interface WorkflowViewState {
  phase: WorkflowPhase;
  busy: string | null;
  error: string | null;
  preparationPaused: boolean;
  preparationDetail?: string | undefined;
  settings: AiSettingsViewState;
  hasApiKey: boolean;
  contextConsentRequired: boolean;
  analysis: StagedAnalysisSnapshot | null;
  context: QuestionContextPackage | null;
  thesis: ChangeThesis | null;
  changeBrief: ChangeBrief | null;
  questionPurpose: string | null;
  question: UnderstandingQuestion | null;
  evaluation: AnswerEvaluation | null;
  receipt: VerificationReceipt | null;
  gateState: ReceiptGateStatus["state"] | "unavailable" | null;
  attemptCount: number;
  hintLevel: 1 | 2 | 3 | null;
  requiresRestatement: boolean;
  questionNumber: number;
  questionTotal: number;
  requiredQuestionNumber: number;
  blockingQuestionTotal: number;
  requiredQuestionTarget: number;
  passedQuestions: number;
  completedAnswers: readonly {
    readonly questionNumber: number;
    readonly question: string;
    readonly answer: string;
  }[];
  replacementCount: number;
  rephraseCount: number;
  originalQuestionWording: string | null;
  questionExplanation: string | null;
  learningProfile: LearningProfile | null;
  pushGateEnabled: boolean | null;
  branchSummaryRequired: boolean | null;
  unstagedFileCount: number;
  ignoredStagedFileCount: number;
  relatedUnselectedFiles: readonly string[];
  groupSuggestions: readonly ChangeSetGroupSuggestion[];
  draft:
    | { readonly type: "free_text"; readonly answer: string }
    | { readonly type: "structured"; readonly answerIds: readonly string[] }
    | null;
  notice: string | null;
  revision: {
    readonly preserved: number;
    readonly regenerated: number;
  } | null;
}

function submittedAnswerLabel(
  question: UnderstandingQuestion,
  submission: AnswerSubmission,
): string {
  if (submission.type === "free_text") return submission.answer;
  const choices =
    question.type === "selection"
      ? question.options
      : question.type === "ordering"
        ? question.steps
        : [];
  return submission.answerIds
    .map(
      (answerId) =>
        choices.find((choice) => choice.id === answerId)?.label ?? answerId,
    )
    .join(question.type === "ordering" ? " → " : ", ");
}

function completedAnswerViews(session: ActiveCheckSession): WorkflowViewState["completedAnswers"] {
  const questions = session.questions ?? [session.question];
  return questions.flatMap((question, index) => {
    const evaluation = session.questionEvaluations?.find(
      (candidate) =>
        candidate.questionId === question.id && candidate.result.passed,
    );
    if (evaluation?.submission === undefined) return [];
    return [{
      questionNumber: index + 1,
      question: question.question,
      answer: submittedAnswerLabel(question, evaluation.submission),
    }];
  });
}

type WorkflowMessage =
  | { readonly type: "ready" }
  | { readonly type: "refresh" }
  | { readonly type: "cancel" }
  | { readonly type: "stopPreparation" }
  | { readonly type: "resumePreparation" }
  | { readonly type: "setApiKey" }
  | { readonly type: "configureAiProvider" }
  | { readonly type: "selectAiProvider"; readonly provider: "openrouter" | "codex" }
  | {
      readonly type: "saveAiSettings";
      readonly openrouterModel: string;
      readonly codexModel: string;
      readonly codexExecutablePath: string;
      readonly providerTimeoutMs: number;
      readonly automaticFallback: boolean;
      readonly openrouterFallbackModels: readonly string[];
    }
  | { readonly type: "resetAiSettings" }
  | { readonly type: "removeApiKey" }
  | { readonly type: "openCodexLogin" }
  | { readonly type: "testAiConnections" }
  | { readonly type: "openNativeAiSettings" }
  | { readonly type: "generateQuestion"; readonly consent: boolean }
  | {
      readonly type: "submitAnswer";
      readonly answer: string;
    }
  | { readonly type: "continueQuestion" }
  | {
      readonly type: "saveDraft";
      readonly questionId: string;
      readonly draftType: "free_text" | "structured";
      readonly answer?: string;
      readonly answerIds?: readonly string[];
    }
  | { readonly type: "showPreviousQuestion" }
  | { readonly type: "issueReceipt" }
  | { readonly type: "commitReviewedChanges" }
  | { readonly type: "reportQuestion" }
  | { readonly type: "rephraseQuestion"; readonly answer?: string }
  | { readonly type: "showQuestionExplanation"; readonly answer?: string }
  | { readonly type: "restoreQuestionWording" }
  | { readonly type: "setLearningAdaptation"; readonly enabled: boolean }
  | { readonly type: "resetLearningConcept"; readonly conceptId: string }
  | { readonly type: "deleteLearningProfile" }
  | {
      readonly type: "openEvidence";
      readonly revision?: "before" | "after";
      readonly contentHash?: string;
      readonly file: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    }
  | { readonly type: "compareWorkingBase"; readonly file: string }
  | { readonly type: "useSuggestedGroup"; readonly groupId: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nonce(): string {
  return randomBytes(18).toString("base64url");
}

function baseAiSettingsState(): AiSettingsViewState {
  const configuration = repositoryConfiguration();
  return {
    provider: configuredAiProvider().provider,
    openrouterModel:
      configuration.get<string>("openrouterModel", DEFAULT_OPENROUTER_MODEL).trim() ||
      DEFAULT_OPENROUTER_MODEL,
    codexModel: configuration.get<string>("codexModel", "default").trim() || "default",
    codexExecutablePath: configuredCodexExecutablePath(),
    providerTimeoutMs: configuredProviderTimeoutMs(),
    automaticFallback: configuration.get<boolean>("automaticFallback", true),
    openrouterFallbackModels: configuration.get<readonly string[]>(
      "openrouterFallbackModels",
      DEFAULT_OPENROUTER_FALLBACK_MODELS,
    ),
    openrouterConnected: false,
    codexConnected: false,
    openrouterDetail: "Checking stored credentials…",
    codexDetail: "Checking local Codex…",
  };
}

async function promptForApiKey(
  context: vscode.ExtensionContext,
): Promise<boolean> {
  const value = await vscode.window.showInputBox({
    title: "CruxCue: Set OpenRouter API Key",
    prompt:
      "Stored in VS Code SecretStorage. It is never sent to the webview or written to the repository.",
    placeHolder: "sk-or-v1-…",
    password: true,
    ignoreFocusOut: true,
    validateInput: (input) =>
      input.trim().length === 0 ? "Enter an API key." : undefined,
  });
  if (value === undefined) return false;
  await context.secrets.store(API_KEY_SECRET, value.trim());
  return true;
}

export class WorkflowPanel implements vscode.Disposable {
  static current: WorkflowPanel | undefined;
  static #selection: {
    readonly paths?: readonly string[];
    readonly regions?: readonly WorkingTreeChangeRegion[];
  } = {};

  static closeForRepositoryChange(): void {
    WorkflowPanel.current?.panel.dispose();
    WorkflowPanel.#selection = {};
  }

  private static selectionKey(root = selectedRepository()): string {
    if (root === undefined) throw new Error("Choose a CruxCue repository first.");
    return `cruxcue.activeChangeSet:${encodeURIComponent(root)}`;
  }

  static async restoreActiveSelection(
    context: vscode.ExtensionContext,
    workingDirectory: string,
  ): Promise<void> {
    const stored = context.workspaceState.get<{
      readonly paths: readonly string[];
      readonly regions?: readonly {
        readonly id: string;
        readonly file: string;
        readonly newStart: number;
      }[];
    }>(WorkflowPanel.selectionKey(workingDirectory));
    WorkflowPanel.#selection = {};
    if (stored === undefined) return;
    if (stored.paths.length === 0) { WorkflowPanel.#selection = { paths: [] }; return; }
    if (stored.regions === undefined) {
      WorkflowPanel.#selection = { paths: stored.paths };
      return;
    }
    try {
      const api = await import("@cruxcue/core/workflow");
      const current = await api.listWorkingTreeChangeRegions(
        workingDirectory,
        stored.paths,
      );
      const used = new Set<string>();
      const regions = stored.regions.map((saved) => {
        const region =
          current.find(
            (candidate) => candidate.id === saved.id && !used.has(candidate.id),
          ) ??
          current.find(
            (candidate) =>
              candidate.file === saved.file &&
              candidate.newStart === saved.newStart &&
              !used.has(candidate.id),
          );
        if (region === undefined) throw new Error("Saved Change Set moved.");
        used.add(region.id);
        return region;
      });
      WorkflowPanel.#selection = { paths: stored.paths, regions };
    } catch {
      WorkflowPanel.#selection = { paths: [] };
      await context.workspaceState.update(WorkflowPanel.selectionKey(workingDirectory), { paths: [] });
      await vscode.window.showWarningMessage("The saved CruxCue selection is no longer valid. Select files again; the review scope has not been expanded.");
    }
  }

  static async setActiveSelection(
    context: vscode.ExtensionContext,
    paths?: readonly string[],
    regions?: readonly WorkingTreeChangeRegion[],
  ): Promise<void> {
    WorkflowPanel.#selection = {
      ...(paths === undefined ? {} : { paths }),
      ...(regions === undefined ? {} : { regions }),
    };
    await context.workspaceState.update(
      WorkflowPanel.selectionKey(),
      paths === undefined
        ? undefined
        : {
            paths,
            ...(regions === undefined
              ? {}
              : {
                  regions: regions.map((region) => ({
                    id: region.id,
                    file: region.file,
                    newStart: region.newStart,
                  })),
                }),
          },
    );
    if (WorkflowPanel.current !== undefined) {
      WorkflowPanel.current.#selectedPaths = paths;
      WorkflowPanel.current.#selectedRegions = regions;
      WorkflowPanel.current.updatePanelTitle();
    }
  }

  static async refreshActiveSelection(
    context: vscode.ExtensionContext,
    workingDirectory: string,
  ): Promise<{
    readonly paths?: readonly string[];
    readonly regions?: readonly WorkingTreeChangeRegion[];
  }> {
    const selection = WorkflowPanel.#selection;
    if (selection.paths === undefined || selection.regions === undefined) {
      return selection;
    }
    const api = await import("@cruxcue/core/workflow");
    const current = await api.listWorkingTreeChangeRegions(
      workingDirectory,
      selection.paths,
    );
    const used = new Set<string>();
    const regions = selection.regions.map((saved) => {
      const replacement =
        current.find(
          (candidate) => candidate.id === saved.id && !used.has(candidate.id),
        ) ??
        current.find(
          (candidate) =>
            candidate.file === saved.file &&
            candidate.newStart === saved.newStart &&
            !used.has(candidate.id),
        );
      if (replacement === undefined) {
        throw new Error(
          `A selected region moved or was removed: ${saved.file}:${saved.newStart}. Create a new Change Set selection.`,
        );
      }
      used.add(replacement.id);
      return replacement;
    });
    await WorkflowPanel.setActiveSelection(context, selection.paths, regions);
    return WorkflowPanel.#selection;
  }

  static async createOrShow(
    context: vscode.ExtensionContext,
    onGateChanged: () => void,
    onStopPreparation: () => Promise<void>,
    onResumePreparation: () => Promise<void>,
    selectedPaths?: readonly string[],
    selectedRegions?: readonly WorkingTreeChangeRegion[],
  ): Promise<WorkflowPanel> {
    const selection =
      selectedPaths === undefined && selectedRegions === undefined
        ? WorkflowPanel.#selection
        : { paths: selectedPaths, regions: selectedRegions };
    if (WorkflowPanel.current !== undefined) {
      WorkflowPanel.current.#selectedPaths = selection.paths;
      WorkflowPanel.current.#selectedRegions = selection.regions;
      WorkflowPanel.current.updatePanelTitle();
      WorkflowPanel.current.panel.reveal(vscode.ViewColumn.One);
      await WorkflowPanel.current.refreshAnalysis();
      return WorkflowPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      "cruxcue.workflow",
      "CruxCue — Change Flight Recorder",
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [],
      },
    );
    WorkflowPanel.current = new WorkflowPanel(
      panel,
      context,
      onGateChanged,
      onStopPreparation,
      onResumePreparation,
      selection.paths,
      selection.regions,
    );
    await WorkflowPanel.current.refreshAnalysis();
    return WorkflowPanel.current;
  }

  static async setApiKey(context: vscode.ExtensionContext): Promise<void> {
    if (await promptForApiKey(context)) {
      await WorkflowPanel.current?.updateApiKeyState();
      await vscode.window.showInformationMessage(
        "CruxCue OpenRouter API key stored in VS Code SecretStorage.",
      );
    }
  }

  readonly #disposables: vscode.Disposable[] = [];
  #workflowApi: Promise<WorkflowApi> | undefined;
  #wasmConfigured = false;
  #refreshGeneration = 0;
  #operationController: AbortController | undefined;
  #leftMainViewForCurrentCheck = false;
  #backgroundPreparing = false;
  #preparingQuestions = false;
  #selectedPaths: readonly string[] | undefined;
  #selectedRegions: readonly WorkingTreeChangeRegion[] | undefined;
  #state: WorkflowViewState = {
    phase: "loading",
    busy: "Reading unstaged changes",
    error: null,
    preparationPaused: false,
    settings: baseAiSettingsState(),
    hasApiKey: false,
    contextConsentRequired: true,
    analysis: null,
    context: null,
    thesis: null,
    changeBrief: null,
    questionPurpose: null,
    question: null,
    evaluation: null,
    receipt: null,
    gateState: null,
    attemptCount: 0,
    hintLevel: null,
    requiresRestatement: false,
    questionNumber: 0,
    questionTotal: 0,
    requiredQuestionNumber: 0,
    blockingQuestionTotal: 0,
    requiredQuestionTarget: 0,
    passedQuestions: 0,
    completedAnswers: [],
    replacementCount: 0,
    rephraseCount: 0,
    originalQuestionWording: null,
    questionExplanation: null,
    learningProfile: null,
    pushGateEnabled: null,
    branchSummaryRequired: null,
    unstagedFileCount: 0,
    ignoredStagedFileCount: 0,
    relatedUnselectedFiles: [],
    groupSuggestions: [],
    draft: null,
    notice: null,
    revision: null,
  };

  private constructor(
    readonly panel: vscode.WebviewPanel,
    readonly context: vscode.ExtensionContext,
    readonly onGateChanged: () => void,
    readonly onStopPreparation: () => Promise<void>,
    readonly onResumePreparation: () => Promise<void>,
    selectedPaths?: readonly string[],
    selectedRegions?: readonly WorkingTreeChangeRegion[],
  ) {
    this.#selectedPaths = selectedPaths;
    this.#selectedRegions = selectedRegions;
    this.updatePanelTitle();
    panel.webview.html = focusedWebviewHtml(nonce());
    this.#disposables.push(
      panel.onDidDispose(() => this.dispose()),
      panel.webview.onDidReceiveMessage(
        async (message: unknown) => await this.handleMessage(message),
      ),
    );
    this.postState();
  }

  dispose(): void {
    if (WorkflowPanel.current === this) WorkflowPanel.current = undefined;
    this.#operationController?.abort();
    for (const disposable of this.#disposables.splice(0)) disposable.dispose();
  }

  async repositoryChanged(): Promise<void> {
    if (this.panel.visible && !this.#backgroundPreparing && !this.#operationController) await this.refreshAnalysis();
  }

  async showSettings(): Promise<void> {
    this.panel.reveal();
    await this.refreshAiSettingsState();
    await this.panel.webview.postMessage({ type: "openSettings" });
  }

  backgroundPreparationProgress(stage: string, elapsedMs: number): void {
    this.#backgroundPreparing = true;
    this.#state = { ...this.#state, busy: "Preparing questions", preparationPaused: false, preparationDetail: `${stage} · ${Math.floor(elapsedMs / 1000)}s` };
    this.postState();
  }

  backgroundPreparationFinished(): void { this.#backgroundPreparing = false; }

  backgroundPreparationFailed(message: string): void {
    this.#backgroundPreparing = false;
    if (!this.panel.visible) return;
    this.#state = {
      ...this.#state,
      busy: null,
      error: message,
      preparationPaused: false,
      preparationDetail: undefined,
    };
    this.postState();
  }

  backgroundPreparationStarted(): void {
    this.#refreshGeneration += 1;
    this.#backgroundPreparing = true;
    if (!this.panel.visible) return;
    this.#state = {
      ...this.#state,
      busy: "Preparing questions",
      error: null,
      preparationPaused: false,
    };
    this.postState();
  }

  backgroundPreparationSettling(): void {
    this.#backgroundPreparing = false;
    if (!this.panel.visible) return;
    this.#state = {
      ...this.#state,
      busy: null,
      error: null,
      notice: "Changes detected. Question preparation will resume when the Change Set settles.",
      preparationPaused: false,
    };
    this.postState();
  }

  backgroundPreparationPaused(): void {
    this.#backgroundPreparing = false;
    if (!this.panel.visible) return;
    this.#state = {
      ...this.#state,
      busy: null,
      error: null,
      preparationPaused: true,
    };
    this.postState();
  }

  private readonly repositoryRoot = selectedRepository();

  private workingDirectory(): string {
    const directory = this.repositoryRoot;
    if (directory === undefined) throw new Error("Choose a CruxCue repository first.");
    return directory;
  }

  private updatePanelTitle(): void {
    this.panel.title =
      this.#selectedPaths === undefined
        ? `CruxCue — ${basename(this.workingDirectory())} — Unstaged Change Set`
        : `CruxCue — ${basename(this.workingDirectory())} — Change Set (${this.#selectedRegions?.length ?? this.#selectedPaths.length} regions)`;
  }

  static activeSelection(): {
    readonly paths?: readonly string[];
    readonly regions?: readonly WorkingTreeChangeRegion[];
  } {
    const current = WorkflowPanel.current;
    if (current === undefined) return WorkflowPanel.#selection;
    return {
      ...(current.#selectedPaths === undefined
        ? {}
        : { paths: current.#selectedPaths }),
      ...(current.#selectedRegions === undefined
        ? {}
        : { regions: current.#selectedRegions }),
    };
  }

  private async withCandidateIndex<T>(
    api: WorkflowApi,
    operation: (candidate: WorkingTreeCandidateIndex) => Promise<T>,
  ): Promise<T> {
    if (this.#selectedRegions !== undefined) {
      return await api.withSelectedWorkingTreeRegionCandidateIndex(
        this.workingDirectory(),
        this.#selectedRegions,
        operation,
      );
    }
    return this.#selectedPaths === undefined
      ? await api.withWorkingTreeCandidateIndex(this.workingDirectory(), operation)
      : await api.withSelectedWorkingTreeCandidateIndex(
          this.workingDirectory(),
          this.#selectedPaths,
          operation,
        );
  }

  private async api(): Promise<WorkflowApi> {
    this.#workflowApi ??= import("@cruxcue/core/workflow");
    const api = await this.#workflowApi;
    if (!this.#wasmConfigured) {
      api.configureJavaParserWasmPaths({
        runtime: join(
          this.context.extensionPath,
          "dist",
          "assets",
          "web-tree-sitter.wasm",
        ),
        java: join(
          this.context.extensionPath,
          "dist",
          "assets",
          "tree-sitter-java.wasm",
        ),
      });
      this.#wasmConfigured = true;
    }
    return api;
  }

  private async refreshSelectedRegions(api: WorkflowApi): Promise<void> {
    if (this.#selectedRegions === undefined || this.#selectedPaths === undefined) {
      return;
    }
    const current = await api.listWorkingTreeChangeRegions(
      this.workingDirectory(),
      this.#selectedPaths,
    );
    const used = new Set<string>();
    this.#selectedRegions = this.#selectedRegions.map((selected) => {
      const exact = current.find(
        (candidate) => candidate.id === selected.id && !used.has(candidate.id),
      );
      const replacement =
        exact ??
        current.find(
          (candidate) =>
            candidate.file === selected.file &&
            candidate.newStart === selected.newStart &&
            !used.has(candidate.id),
        );
      if (replacement === undefined) {
        throw new Error(
          `A selected region no longer exists: ${selected.file}:${selected.newStart}. Create a new Change Set selection.`,
        );
      }
      used.add(replacement.id);
      return replacement;
    });
    await WorkflowPanel.setActiveSelection(
      this.context,
      this.#selectedPaths,
      this.#selectedRegions,
    );
  }

  private model(): string {
    return configuredAiProvider().model;
  }

  private providerId(): "openrouter" | "codex" {
    return configuredAiProvider().provider;
  }

  private async providerReady(api?: WorkflowApi): Promise<boolean> {
    return (
      await configuredProviderAccess(api ?? (await this.api()), this.context)
    ).available;
  }

  private async loadAiSettingsState(api?: WorkflowApi): Promise<AiSettingsViewState> {
    const current = baseAiSettingsState();
    const workflowApi = api ?? (await this.api());
    const [storedKey, codexStatus] = await Promise.all([
      this.context.secrets.get(API_KEY_SECRET),
      workflowApi.checkCodexAvailability({
        executablePath: current.codexExecutablePath,
      }),
    ]);
    const openrouterConnected =
      Boolean(storedKey?.trim()) || Boolean(process.env.OPENROUTER_API_KEY?.trim());
    return {
      ...current,
      openrouterConnected,
      codexConnected: codexStatus.available,
      openrouterDetail: openrouterConnected
        ? "API key available in VS Code SecretStorage."
        : "Add an OpenRouter API key to connect.",
      codexDetail: codexStatus.detail,
    };
  }

  private async refreshAiSettingsState(notice?: string): Promise<void> {
    this.#state = {
      ...this.#state,
      settings: await this.loadAiSettingsState(),
      ...(notice === undefined ? {} : { notice }),
    };
    this.postState();
  }

  private async captureCandidateIdentity(api: WorkflowApi) {
    return await this.withCandidateIndex(
      api,
      async ({ repositoryRoot, environment }) =>
        await api.captureChangeIdentity(repositoryRoot, { environment }),
    );
  }

  private async captureCandidateIdentityAndPolicy(api: WorkflowApi) {
    return await this.withCandidateIndex(
      api,
      async ({ repositoryRoot, environment }) => {
        const [identity, repositoryPolicy] = await Promise.all([
          api.captureChangeIdentity(repositoryRoot, { environment }),
          api.loadRepositoryPolicy(repositoryRoot, { environment }),
        ]);
        return { identity, repositoryPolicy };
      },
    );
  }

  private async updateApiKeyState(): Promise<void> {
    const settings = await this.loadAiSettingsState();
    this.#state = {
      ...this.#state,
      hasApiKey: await this.providerReady(),
      settings,
    };
    this.postState();
  }

  private postState(): void {
    const question = this.#state.question;
    let publicQuestion: unknown = question;
    if (question !== null) {
      publicQuestion =
        question.type === "selection"
          ? (({
              requiredConcepts: _requiredConcepts,
              correctOptionIds: _correctOptionIds,
              ...safe
            }) => safe)(question)
          : question.type === "ordering"
            ? (({
                requiredConcepts: _requiredConcepts,
                correctOrder: _correctOrder,
                ...safe
              }) => safe)(question)
            : (({ requiredConcepts: _requiredConcepts, ...safe }) => safe)(
                question,
              );
    }
    void this.panel.webview.postMessage({
      type: "state",
      state: {
        ...this.#state,
        question: publicQuestion,
        selectedPathCount: this.#selectedPaths?.length ?? null,
        selectedRegionCount: this.#selectedRegions?.length ?? null,
      },
    });
  }

  private async refreshAnalysis(): Promise<void> {
    const remoteOperation = this.#operationController;
    this.#operationController = undefined;
    remoteOperation?.abort();
    const generation = ++this.#refreshGeneration;
    this.#state = {
      ...this.#state,
      busy: "Reading unstaged changes",
      error: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      await this.refreshSelectedRegions(api);
      const [prepared, hasApiKey, learningProfile, settings, changeScope] = await Promise.all([
        this.withCandidateIndex(
          api,
          async ({ repositoryRoot, environment }) => {
            const [analysis, repositoryPolicy] = await Promise.all([
              api.analyzeStagedChanges(repositoryRoot, { environment }),
              api.loadRepositoryPolicy(repositoryRoot, { environment }),
            ]);
            let contextPackage: QuestionContextPackage | null = null;
            let contextError: string | null = null;
            let contextConsentRequired = true;
            try {
              contextPackage = await api.buildQuestionContextPackage(analysis, {
                provider: this.providerId(),
                model: this.model(),
                gitEnvironment: environment,
                goal: repositoryConfiguration(this.workingDirectory()).get<string>("reviewGoal", ""),
              });
              contextConsentRequired = !(
                await api.checkRemoteProviderConsent(
                  repositoryRoot,
                  contextPackage.provider,
                  repositoryPolicy,
                  contextPackage,
                )
              ).valid;
            } catch (error) {
              contextError = errorMessage(error);
            }
            return {
              analysis,
              repositoryPolicy,
              contextPackage,
              contextError,
              contextConsentRequired,
            };
          },
        ),
        this.providerReady(api),
        api.buildLearningProfile(workingDirectory).catch(() => null),
        this.loadAiSettingsState(api),
        api.inspectWorkingTreeChangeScope(workingDirectory),
      ]);
      const {
        analysis,
        repositoryPolicy,
        contextError,
        contextConsentRequired,
      } = prepared;
      let contextPackage = prepared.contextPackage;
      const pushGateEnabled = repositoryPolicy.enforcement.pushGateEnabled;
      const branchSummaryRequired =
        repositoryPolicy.enforcement.requireBranchSummaryForHighRisk;
      const requiredQuestionTarget = api.requiredBlockingQuestionsForRisk(
        repositoryPolicy.enforcement,
        analysis.risk.level,
      );
      const groupSuggestions = api.suggestChangeSetGroups(analysis);
      let relatedUnselectedFiles: readonly string[] = [];
      if (this.#selectedPaths !== undefined) {
        const allWorkingAnalysis = await api.withWorkingTreeCandidateIndex(
          workingDirectory,
          async ({ repositoryRoot, environment }) =>
            await api.analyzeStagedChanges(repositoryRoot, { environment }),
        );
        const selected = new Set(this.#selectedPaths);
        const related = new Set([
          ...analysis.changeMap.callers.map((caller) => caller.file),
          ...analysis.relevantTests.map((test) => test.file),
        ]);
        relatedUnselectedFiles = allWorkingAnalysis.changedFiles.filter(
          (file) => !selected.has(file) && related.has(file),
        );
      }

      let question: UnderstandingQuestion | null = null;
      let thesis: ChangeThesis | null = null;
      let changeBrief: ChangeBrief | null = null;
      let questionPurpose: string | null = null;
      let evaluation: AnswerEvaluation | null = null;
      let attemptCount = 0;
      let hintLevel: 1 | 2 | 3 | null = null;
      let requiresRestatement = false;
      let questionNumber = 0;
      let questionTotal = 0;
      let requiredQuestionNumber = 0;
      let blockingQuestionTotal = 0;
      let passedQuestions = 0;
      let completedAnswers: WorkflowViewState["completedAnswers"] = [];
      let replacementCount = 0;
      let rephraseCount = 0;
      let originalQuestionWording: string | null = null;
      let questionExplanation: string | null = null;
      let draft: WorkflowViewState["draft"] = null;
      let revision: WorkflowViewState["revision"] = null;
      try {
        let session = await api.loadActiveCheck(workingDirectory);
        api.assertActiveCheckMatchesChange(session, analysis.identity);
        if (
          session.context.provider !== this.providerId() ||
          session.context.model !== this.model() ||
          JSON.stringify(session.context.workContext) !== JSON.stringify(api.workContextFromGoal(repositoryConfiguration(this.workingDirectory()).get<string>("reviewGoal", "")))
        ) {
          throw new Error("The active check belongs to a different provider or model.");
        }
        if (
          session.questionStyleVersion !== api.CURRENT_QUESTION_STYLE_VERSION
        ) {
          throw new Error("The saved questions use an older writing style.");
        }
        contextPackage = session.context;
        thesis = session.thesis ?? null;
        questionPurpose = session.reviewPlan?.concepts.find(c => c.id === (session.question.type === "free_text" ? session.question.reviewConceptId : undefined))?.finding?.consequence ?? null;
        changeBrief = session.changeBrief ?? (
          session.thesis === undefined
            ? null
            : api.buildChangeBrief(session.context, session.thesis)
        );
        const savedQuestions = session.questions ?? [session.question];
        const repairedQuestions = api.ensureQuestionSetMeetsBlockingTarget(
          session.context,
          savedQuestions,
          requiredQuestionTarget,
        );
        if (repairedQuestions.length !== savedQuestions.length) {
          session = api.ActiveCheckSessionSchema.parse({
            ...session,
            questions: repairedQuestions,
          });
          await api.saveActiveCheck(analysis.identity.repositoryRoot, session);
        }
        const questions = session.questions ?? [session.question];
        for (const candidate of questions) {
          if (candidate.type === "free_text") {
            api.validateGroundedQuestion(candidate, session.context, {
              allowPersistedCoachingQuestion: true,
            });
          }
        }
        question = session.question;
        evaluation = session.evaluation?.result ?? null;
        questionTotal = questions.length;
        const blockingQuestions = questions.filter(
          (candidate) => candidate.blocking,
        );
        const blockingQuestionIds = new Set(
          blockingQuestions.map((candidate) => candidate.id),
        );
        blockingQuestionTotal = blockingQuestionIds.size;
        requiredQuestionNumber = question.blocking
          ? blockingQuestions.findIndex(
              (candidate) => candidate.id === question?.id,
            ) + 1
          : 0;
        questionNumber =
          questions.findIndex((candidate) => candidate.id === question?.id) + 1;
        passedQuestions =
          session.questionEvaluations?.filter(
            (candidate) =>
              candidate.result.passed &&
              blockingQuestionIds.has(candidate.questionId),
          ).length ??
          (question.blocking && evaluation?.passed === true ? 1 : 0);
        completedAnswers = completedAnswerViews(session);
        replacementCount = session.replacementCount ?? 0;
        const rephrase = session.questionRephrases?.find(
          (entry) => entry.questionId === question?.id,
        );
        rephraseCount = rephrase?.count ?? 0;
        originalQuestionWording =
          rephrase !== undefined &&
          rephrase.originalQuestion !== question.question
            ? rephrase.originalQuestion
            : null;
        questionExplanation =
          session.questionExplanations?.find(
            (entry) => entry.questionId === question?.id,
          )?.explanation ?? null;
        const savedDraft = session.drafts?.find(
          (candidate) => candidate.questionId === question?.id,
        );
        draft =
          savedDraft === undefined
            ? null
            : savedDraft.type === "free_text"
              ? { type: "free_text", answer: savedDraft.answer }
              : { type: "structured", answerIds: savedDraft.answerIds };
        revision =
          session.revision === undefined
            ? null
            : {
                preserved: session.revision.preservedQuestionIds.length,
                regenerated: session.revision.regeneratedQuestionIds.length,
              };
        attemptCount =
          session.attempts?.filter(
            (attempt) => attempt.result.questionId === question?.id,
          ).length ?? 0;
        const latestAttempt = session.attempts?.at(-1);
        hintLevel = latestAttempt?.hintLevel ?? null;
        requiresRestatement = latestAttempt?.requiresRestatement ?? false;
      } catch (error) {
        if (!(error instanceof api.ActiveCheckNotFoundError)) {
          // A stale session is expected after working changes; fresh analysis wins.
        }
      }

      let receipt: VerificationReceipt | null = null;
      let gateState: ReceiptGateStatus["state"] | "unavailable" = "unavailable";
      try {
        const status = await api.checkReceiptStatusForAnalysis(
          analysis,
          repositoryPolicy,
        );
        gateState = status.state;
        if (status.state === "valid") receipt = status.receipt;
      } catch {
        // The status bar reports detailed storage/repository errors separately.
      }

      if (generation !== this.#refreshGeneration) return;
      const allBlockingQuestionsPassed =
        blockingQuestionTotal > 0 &&
        passedQuestions >= blockingQuestionTotal;
      const phase: WorkflowPhase =
        gateState === "valid" || gateState === "not_required"
          ? "verified"
          : evaluation?.passed === true
            ? allBlockingQuestionsPassed
              ? "passed"
              : "question_passed"
            : evaluation === null
              ? question === null
                ? "preview"
                : "question"
              : "failed";
      this.#state = {
        phase,
        busy: null,
        error: contextPackage === null ? contextError : null,
        hasApiKey,
        contextConsentRequired,
        analysis,
        context: contextPackage,
        thesis,
        changeBrief,
        questionPurpose,
        question,
        evaluation,
        receipt,
        gateState,
        attemptCount,
        hintLevel,
        requiresRestatement,
        questionNumber,
        questionTotal,
        requiredQuestionNumber,
        blockingQuestionTotal,
        requiredQuestionTarget,
        passedQuestions,
        completedAnswers,
        replacementCount,
        rephraseCount,
        originalQuestionWording,
        questionExplanation,
        learningProfile,
        pushGateEnabled,
        branchSummaryRequired,
        unstagedFileCount: changeScope.unstagedPaths.length,
        ignoredStagedFileCount: changeScope.stagedPaths.length,
        relatedUnselectedFiles,
        groupSuggestions,
        draft,
        notice: null,
        revision,
        preparationPaused: this.#state.preparationPaused,
        settings,
      };
    } catch (error) {
      if (generation !== this.#refreshGeneration) return;
      this.#state = {
        ...this.#state,
        phase: "preview",
        busy: null,
        error: errorMessage(error),
      };
    }
    this.postState();
  }

  private async selectAiProvider(provider: "openrouter" | "codex"): Promise<void> {
    await repositoryConfiguration()
      .update("aiProvider", provider, vscode.ConfigurationTarget.Global);
    await this.refreshAnalysis();
    await this.refreshAiSettingsState(
      `${provider === "codex" ? "Local Codex" : "OpenRouter"} selected for new checks.`,
    );
  }

  private async saveAiSettings(
    settings: Extract<WorkflowMessage, { readonly type: "saveAiSettings" }>,
  ): Promise<void> {
    const openrouterModel = settings.openrouterModel.trim();
    const codexModel = settings.codexModel.trim();
    const codexExecutablePath = settings.codexExecutablePath.trim();
    const timeout = Number(settings.providerTimeoutMs);
    const fallbackModels = [...new Set(
      settings.openrouterFallbackModels
        .map((model) => model.trim())
        .filter((model) => model.length > 0 && model !== openrouterModel),
    )].slice(0, 3);
    if (openrouterModel.length === 0) throw new Error("Enter an OpenRouter model ID.");
    if (codexModel.length === 0) throw new Error("Enter a Codex model or use default.");
    if (codexExecutablePath.length === 0) throw new Error("Enter the Codex executable path.");
    if (!Number.isInteger(timeout) || timeout < 10_000 || timeout > 300_000) {
      throw new Error("Provider timeout must be between 10,000 and 300,000 ms.");
    }
    const configuration = repositoryConfiguration();
    await Promise.all([
      configuration.update("openrouterModel", openrouterModel, vscode.ConfigurationTarget.Global),
      configuration.update("codexModel", codexModel, vscode.ConfigurationTarget.Global),
      configuration.update("codexExecutablePath", codexExecutablePath, vscode.ConfigurationTarget.Global),
      configuration.update("providerTimeoutMs", timeout, vscode.ConfigurationTarget.Global),
      configuration.update("automaticFallback", settings.automaticFallback, vscode.ConfigurationTarget.Global),
      configuration.update("openrouterFallbackModels", fallbackModels, vscode.ConfigurationTarget.Global),
    ]);
    await this.refreshAnalysis();
    await this.refreshAiSettingsState("AI settings saved. New checks will use this configuration.");
  }

  private async resetAiSettings(): Promise<void> {
    const configuration = repositoryConfiguration();
    await Promise.all([
      configuration.update("openrouterModel", undefined, vscode.ConfigurationTarget.Global),
      configuration.update("codexModel", undefined, vscode.ConfigurationTarget.Global),
      configuration.update("codexExecutablePath", undefined, vscode.ConfigurationTarget.Global),
      configuration.update("providerTimeoutMs", undefined, vscode.ConfigurationTarget.Global),
      configuration.update("automaticFallback", undefined, vscode.ConfigurationTarget.Global),
      configuration.update("openrouterFallbackModels", undefined, vscode.ConfigurationTarget.Global),
    ]);
    await this.refreshAnalysis();
    await this.refreshAiSettingsState("Recommended AI defaults restored.");
  }

  private async handleMessage(message: unknown): Promise<void> {
    if (typeof message !== "object" || message === null || !("type" in message))
      return;
    const value = message as Partial<WorkflowMessage>;
    switch (value.type) {
      case "ready":
        this.postState();
        void this.refreshAiSettingsState().catch((error: unknown) =>
          this.showError(errorMessage(error)),
        );
        return;
      case "refresh":
        await this.refreshAnalysis();
        return;
      case "cancel":
        if (this.#operationController !== undefined) {
          this.#operationController.abort();
        } else {
          await this.onStopPreparation();
        }
        return;
      case "stopPreparation":
        await this.onStopPreparation();
        return;
      case "resumePreparation":
        await this.onResumePreparation();
        return;
      case "setApiKey":
        if (await promptForApiKey(this.context)) {
          await this.updateApiKeyState();
          if (
            this.#state.context !== null &&
            !this.#state.contextConsentRequired &&
            this.#state.question === null
          ) {
            await this.prepareQuestionSet(false);
          }
        }
        return;
      case "configureAiProvider":
        await vscode.commands.executeCommand(
          "cruxcue.configureAiProvider",
        );
        return;
      case "selectAiProvider":
        if (value.provider !== "openrouter" && value.provider !== "codex") return;
        try {
          await this.selectAiProvider(value.provider);
        } catch (error) {
          this.showError(errorMessage(error));
        }
        return;
      case "saveAiSettings":
        if (
          typeof value.openrouterModel !== "string" ||
          typeof value.codexModel !== "string" ||
          typeof value.codexExecutablePath !== "string" ||
          typeof value.providerTimeoutMs !== "number" ||
          typeof value.automaticFallback !== "boolean" ||
          !Array.isArray(value.openrouterFallbackModels) ||
          !value.openrouterFallbackModels.every((model) => typeof model === "string")
        ) return;
        try {
          await this.saveAiSettings(value as Extract<WorkflowMessage, { readonly type: "saveAiSettings" }>);
        } catch (error) {
          this.showError(errorMessage(error));
        }
        return;
      case "resetAiSettings":
        try {
          await this.resetAiSettings();
        } catch (error) {
          this.showError(errorMessage(error));
        }
        return;
      case "removeApiKey":
        if (
          (await vscode.window.showWarningMessage(
            "Remove the OpenRouter API key stored by CruxCue on this computer?",
            { modal: true },
            "Remove key",
          )) === undefined
        ) return;
        await this.context.secrets.delete(API_KEY_SECRET);
        await this.updateApiKeyState();
        await this.refreshAiSettingsState("Stored OpenRouter API key removed.");
        return;
      case "openCodexLogin": {
        const terminal = vscode.window.createTerminal({ name: "Codex Login" });
        terminal.show();
        terminal.sendText("codex login", true);
        return;
      }
      case "testAiConnections":
        await this.refreshAiSettingsState("Connection status refreshed.");
        return;
      case "openNativeAiSettings":
        await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          "@ext:teatosun.cruxcue",
        );
        return;
      case "generateQuestion":
        // Re-check persisted consent; an old panel snapshot is not authoritative.
        await this.prepareQuestionSet(value.consent === true);
        return;
      case "submitAnswer":
        if (typeof value.answer !== "string") {
          this.showError("Write an answer before submitting it.");
          return;
        }
        await this.submitAnswer(value.answer);
        return;
      case "continueQuestion":
        await this.continueQuestion();
        return;
      case "saveDraft":
        if (
          typeof value.questionId !== "string" ||
          (value.draftType !== "free_text" &&
            value.draftType !== "structured")
        ) {
          return;
        }
        await this.saveDraft(
          value.questionId,
          value.draftType,
          value.answer,
          value.answerIds,
        );
        return;
      case "showPreviousQuestion":
        await this.showPreviousQuestion();
        return;
      case "issueReceipt":
        await this.issueReceipt();
        return;
      case "commitReviewedChanges":
        await this.commitReviewedChanges();
        return;
      case "reportQuestion":
        await this.reportQuestion();
        return;
      case "rephraseQuestion":
        if (
          typeof value.answer === "string" &&
          this.#state.question?.type === "free_text"
        ) {
          await this.saveDraft(
            this.#state.question.id,
            "free_text",
            value.answer,
          );
        }
        await this.rephraseQuestion();
        return;
      case "showQuestionExplanation":
        if (
          typeof value.answer === "string" &&
          this.#state.question?.type === "free_text"
        ) {
          await this.saveDraft(
            this.#state.question.id,
            "free_text",
            value.answer,
          );
        }
        await this.showQuestionExplanation();
        return;
      case "restoreQuestionWording":
        await this.restoreQuestionWording();
        return;
      case "setLearningAdaptation":
        if (typeof value.enabled !== "boolean") return;
        await this.setLearningAdaptation(value.enabled);
        return;
      case "resetLearningConcept":
        if (typeof value.conceptId !== "string") return;
        await this.resetLearningConcept(value.conceptId);
        return;
      case "deleteLearningProfile":
        await this.deleteLearningProfile();
        return;
      case "openEvidence":
        if (
          typeof value.file !== "string" ||
          typeof value.lineStart !== "number" ||
          typeof value.lineEnd !== "number"
        ) {
          this.showError("The evidence location is invalid.");
          return;
        }
        await this.openEvidence(value.file, value.lineStart, value.lineEnd, value.revision === "before" ? "before" : "after", typeof value.contentHash === "string" ? value.contentHash : undefined);
        return;
      case "compareWorkingBase":
        if (typeof value.file !== "string") {
          this.showError("The comparison path is invalid.");
          return;
        }
        await this.compareWorkingBase(value.file);
        return;
      case "useSuggestedGroup":
        if (typeof value.groupId !== "string") return;
        await this.useSuggestedGroup(value.groupId);
    }
  }

  private async useSuggestedGroup(groupId: string): Promise<void> {
    const group = this.#state.groupSuggestions.find(
      (candidate) => candidate.id === groupId,
    );
    if (group === undefined) {
      this.showError("The suggested Change Set group is no longer available.");
      return;
    }
    const api = await this.api();
    const regions = await api.listWorkingTreeChangeRegions(
      this.workingDirectory(),
      group.files,
    );
    await WorkflowPanel.setActiveSelection(this.context, group.files, regions);
    await this.refreshAnalysis();
    this.onGateChanged();
  }

  private repositoryFile(file: string): string {
    if (isAbsolute(file)) throw new Error("Evidence paths must be repository-relative.");
    const root = this.workingDirectory();
    const path = resolve(root, file);
    const fromRoot = relative(root, path);
    if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`)) {
      throw new Error("Evidence path escapes the open repository.");
    }
    return path;
  }

  private async openEvidence(
    file: string,
    lineStart: number,
    lineEnd: number,
    revision: "before" | "after",
    contentHash?: string,
  ): Promise<void> {
    try {
      this.#leftMainViewForCurrentCheck = true;
      this.repositoryFile(file);
      const snippet = this.#state.context?.snippets.find(item => item.file === file &&
        (item.revision ?? "after") === revision && item.contentHash === contentHash &&
        lineStart >= item.lineStart && lineEnd <= item.lineEnd);
      if (snippet === undefined) throw new Error("The captured evidence is no longer available. Refresh the review.");
      const document = await vscode.workspace.openTextDocument({
        content: `Captured ${revision} evidence: ${file}, lines ${snippet.lineStart}–${snippet.lineEnd}\n\n${snippet.content}`,
        language: "plaintext",
      });
      lineStart = lineStart - snippet.lineStart + 3;
      lineEnd = lineEnd - snippet.lineStart + 3;
      const editor = await vscode.window.showTextDocument(document, {
        preview: true,
        preserveFocus: false,
        viewColumn: vscode.ViewColumn.Beside,
      });
      const start = Math.max(0, Math.min(document.lineCount - 1, lineStart - 1));
      const end = Math.max(start, Math.min(document.lineCount - 1, lineEnd - 1));
      const range = new vscode.Range(start, 0, end, document.lineAt(end).text.length);
      editor.selection = new vscode.Selection(range.start, range.end);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async compareWorkingBase(file: string): Promise<void> {
    try {
      this.#leftMainViewForCurrentCheck = true;
      const workingPath = this.repositoryFile(file);
      const api = await this.api();
      const root = this.workingDirectory();
      const [base, workingBytes] = await Promise.all([
        api.readBaseFile(root, file),
        vscode.workspace.fs.readFile(vscode.Uri.file(workingPath)),
      ]);
      const working = Buffer.from(workingBytes).toString("utf8");
      const extension = file.split(".").at(-1)?.toLowerCase();
      const language =
        ({
          java: "java",
          py: "python",
          js: "javascript",
          jsx: "javascriptreact",
          ts: "typescript",
          tsx: "typescriptreact",
          go: "go",
          rs: "rust",
          rb: "ruby",
          php: "php",
        } as Record<string, string>)[extension ?? ""] ?? "plaintext";
      const [baseDocument, workingDocument] = await Promise.all([
        vscode.workspace.openTextDocument({ content: base, language }),
        vscode.workspace.openTextDocument({ content: working, language }),
      ]);
      await vscode.commands.executeCommand(
        "vscode.diff",
        baseDocument.uri,
        workingDocument.uri,
        `${file} — base ↔ working`,
        { preview: true, viewColumn: vscode.ViewColumn.Beside },
      );
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async rephraseQuestion(): Promise<void> {
    if (this.#state.question?.type !== "free_text") {
      this.showError("Only open-ended questions can be rephrased.");
      return;
    }
    if (this.#state.rephraseCount >= 2) {
      this.showError(
        "This question has already been rephrased twice. Report it if the concept is still unclear or unsupported.",
      );
      return;
    }
    if (!(await this.providerReady())) {
      this.showError(`Configure ${this.providerId()} before rephrasing a question.`);
      return;
    }
    const previousOperation = this.#operationController;
    this.#operationController = undefined;
    previousOperation?.abort();
    this.#refreshGeneration += 1;
    const operationController = new AbortController();
    this.#operationController = operationController;
    this.#state = {
      ...this.#state,
      busy: "Rephrasing the same concept more clearly",
      error: null,
      notice: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      if (
        session.question.type !== "free_text" ||
        session.question.id !== this.#state.question?.id
      ) {
        throw new Error("The active question changed. Review it before rephrasing.");
      }
      const provider = await createConfiguredProvider(
        api,
        this.context,
        session.context.model,
        operationController.signal,
      );
      const rephrased = await api.rephraseUnderstandingQuestion(
        session.context,
        session.question,
        provider,
      );
      if (operationController.signal.aborted) {
        throw new Error("The rephrasing request was cancelled. The original wording was kept.");
      }
      if (!session.reviewPlan) throw new Error("Prepare a fresh behavior review before rephrasing.");
      await api.assertQuestionSetQuality(session.context, session.reviewPlan,
        (session.questions ?? [session.question]).map(q => api.FreeTextQuestionSchema.parse(q.id === rephrased.id ? rephrased : q)), provider);
      const updated = api.applyQuestionRephrase(session, rephrased);
      await api.saveActiveCheck(identity.repositoryRoot, updated);
      const history = updated.questionRephrases?.find(
        (entry) => entry.questionId === rephrased.id,
      );
      this.#state = {
        ...this.#state,
        phase: "question",
        busy: null,
        error: null,
        question: rephrased,
        evaluation: null,
        hintLevel: null,
        requiresRestatement: false,
        rephraseCount: history?.count ?? this.#state.rephraseCount + 1,
        originalQuestionWording: history?.originalQuestion ?? null,
        notice:
          "Question rephrased for clarity. The concept, evidence, and pass criteria are unchanged.",
      };
    } catch (error) {
      if (this.#operationController !== operationController) return;
      this.#state = {
        ...this.#state,
        busy: null,
        error: errorMessage(error),
      };
    }
    if (this.#operationController === operationController) {
      this.#operationController = undefined;
    }
    this.postState();
  }

  private async showQuestionExplanation(): Promise<void> {
    if (this.#state.question?.type !== "free_text") {
      this.showError("Only open-ended questions have a written explanation.");
      return;
    }
    if (this.#state.questionExplanation !== null) return;
    if (!(await this.providerReady())) {
      this.showError(`Configure ${this.providerId()} before requesting an explanation.`);
      return;
    }
    const previousOperation = this.#operationController;
    this.#operationController = undefined;
    previousOperation?.abort();
    this.#refreshGeneration += 1;
    const operationController = new AbortController();
    this.#operationController = operationController;
    this.#state = {
      ...this.#state,
      busy: "Preparing an evidence-grounded explanation",
      error: null,
      notice: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      if (
        session.question.type !== "free_text" ||
        session.question.id !== this.#state.question?.id
      ) {
        throw new Error(
          "The active question changed. Review it before requesting an explanation.",
        );
      }
      const savedExplanation = session.questionExplanations?.find(
        (entry) => entry.questionId === session.question.id,
      )?.explanation;
      let updated = session;
      let explanation = savedExplanation;
      if (explanation === undefined) {
        const provider = await createConfiguredProvider(
          api,
          this.context,
          session.context.model,
          operationController.signal,
        );
        explanation = await api.explainUnderstandingQuestion(
          session.context,
          session.question,
          provider,
        );
        if (operationController.signal.aborted) {
          throw new Error(
            "The explanation request was cancelled. The question and progress were unchanged.",
          );
        }
        updated = api.recordQuestionExplanation(session, explanation);
        await api.saveActiveCheck(identity.repositoryRoot, updated);
      }
      this.#state = {
        ...this.#state,
        phase: "question",
        busy: null,
        error: null,
        evaluation: null,
        hintLevel: null,
        requiresRestatement: false,
        questionExplanation: explanation,
        notice:
          "Explanation shown. Read it, then explain the idea in your own words.",
      };
    } catch (error) {
      if (this.#operationController !== operationController) return;
      this.#state = {
        ...this.#state,
        busy: null,
        error: errorMessage(error),
      };
    }
    if (this.#operationController === operationController) {
      this.#operationController = undefined;
    }
    this.postState();
  }

  private async restoreQuestionWording(): Promise<void> {
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      const restored = api.restoreOriginalQuestionWording(session);
      await api.saveActiveCheck(identity.repositoryRoot, restored);
      this.#state = {
        ...this.#state,
        phase: "question",
        busy: null,
        error: null,
        question: restored.question,
        evaluation: null,
        hintLevel: null,
        requiresRestatement: false,
        originalQuestionWording: null,
        notice:
          "Original wording restored. Your draft, attempts, evidence, and progress are unchanged.",
      };
      this.postState();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async reportQuestion(): Promise<void> {
    const selection = await vscode.window.showQuickPick(
      [
        {
          label: "The evidence does not support the question",
          value: "missing_context" as const,
        },
        {
          label: "The question contains an incorrect assumption",
          value: "incorrect" as const,
        },
        { label: "The wording is unclear", value: "ambiguous" as const },
        {
          label: "The question is unrelated to my change",
          value: "not_relevant" as const,
        },
        { label: "Other", value: "other" as const },
      ],
      {
        title: "Why is this Understanding Check invalid?",
        placeHolder: "The report stays in local CruxCue history.",
      },
    );
    if (selection === undefined) return;
    const detail = await vscode.window.showInputBox({
      title: "Optional detail",
      prompt: "Describe what would make the replacement more useful.",
      ignoreFocusOut: true,
    });
    if (detail === undefined) return;
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const session = await api.loadActiveCheck(workingDirectory);
      const feedback = await api.reportQuestionIssue(
        workingDirectory,
        session,
        selection.value,
        detail,
      );
      if ((session.replacementCount ?? 0) < 1) {
        await this.generateQuestion(false, true, feedback.eventId);
      } else {
        this.#state = { ...this.#state, error: null };
        this.postState();
        await vscode.window.showInformationMessage(
          "Question report saved locally. This check's one replacement was already used.",
        );
      }
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private showError(message: string): void {
    this.#state = { ...this.#state, busy: null, error: message };
    this.postState();
  }

  private async setLearningAdaptation(enabled: boolean): Promise<void> {
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      await api.setLearningAdaptationEnabled(workingDirectory, enabled);
      this.#state = {
        ...this.#state,
        learningProfile: await api.buildLearningProfile(workingDirectory),
        error: null,
      };
      this.postState();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async resetLearningConcept(conceptId: string): Promise<void> {
    const confirmation = await vscode.window.showWarningMessage(
      "Reset the saved evidence for this learning concept? Other concepts are unchanged.",
      { modal: true },
      "Reset concept",
    );
    if (confirmation === undefined) return;
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      await api.resetLearningConcept(
        workingDirectory,
        conceptId as LearningConceptId,
      );
      this.#state = {
        ...this.#state,
        learningProfile: await api.buildLearningProfile(workingDirectory),
        error: null,
      };
      this.postState();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async deleteLearningProfile(): Promise<void> {
    const confirmation = await vscode.window.showWarningMessage(
      "Delete the full repository-local CruxCue learning profile? Receipts and gate history are not deleted.",
      { modal: true },
      "Delete learning profile",
    );
    if (confirmation === undefined) return;
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      await api.deleteLearningProfile(workingDirectory);
      this.#state = {
        ...this.#state,
        learningProfile: await api.buildLearningProfile(workingDirectory),
        error: null,
      };
      this.postState();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async prepareQuestionSet(consentApproved: boolean): Promise<void> {
    if (this.#state.busy || this.#preparingQuestions) return;
    this.#preparingQuestions = true;
    // All initial generation uses the single background coordinator. Stopping
    // first also prevents Git notifications racing a consent write.
    const operation = new AbortController();
    this.#operationController = operation;
    this.#refreshGeneration += 1;
    try {
      await this.onStopPreparation();
      if (operation.signal.aborted) return;
      this.#state = { ...this.#state, busy: "Checking permission", preparationPaused: false, error: null };
      this.postState();
      await this.refreshContextConsent(consentApproved, operation.signal);
      if (operation.signal.aborted) return;
      this.#operationController = undefined;
      await this.onResumePreparation();
    } catch (error) {
      if (this.#operationController !== operation) return;
      this.#state = { ...this.#state, busy: null, error: errorMessage(error) };
      this.postState();
    } finally {
      if (this.#operationController === operation) this.#operationController = undefined;
      this.#preparingQuestions = false;
    }
  }

  private async refreshContextConsent(consentApproved: boolean, signal: AbortSignal): Promise<void> {
    const contextPackage = this.#state.context;
    if (!contextPackage) throw new Error("No supported changed text context is ready.");
    const api = await this.api();
    const { identity, repositoryPolicy } = await this.captureCandidateIdentityAndPolicy(api);
    if (identity.changeId !== contextPackage.changeId || contextPackage.provider !== this.providerId() || contextPackage.model !== this.model()) {
      throw new Error("The Change Set or provider changed. Refresh changes before preparing questions.");
    }
    signal.throwIfAborted();
    const consent = await api.checkRemoteProviderConsent(identity.repositoryRoot, contextPackage.provider, repositoryPolicy, contextPackage);
    signal.throwIfAborted();
    this.#state = { ...this.#state, contextConsentRequired: !consent.valid };
    this.postState();
    if (!consent.valid && !consentApproved) throw new Error("Review and approve the current repository payload before preparing questions.");
    if (!consent.valid) await api.saveRemoteProviderConsent(identity.repositoryRoot, contextPackage.provider, repositoryPolicy, new Date(), contextPackage);
    signal.throwIfAborted();
    // Consent is independent of whether the provider subsequently succeeds.
    this.#state = { ...this.#state, contextConsentRequired: false };
    this.postState();
  }

  private async generateQuestion(
    consentApproved: boolean,
    replaceCurrent = false,
    feedbackEventId?: string,
  ): Promise<void> {
    if (this.#state.context === null || this.#state.analysis === null) {
      this.showError("No supported changed text context is ready.");
      return;
    }
    if (
      this.#state.context.provider !== this.providerId() ||
      this.#state.context.model !== this.model()
    ) {
      const previousProvider = this.#state.context.provider;
      const previousModel = this.#state.context.model;
      await this.refreshAnalysis();
      this.showError(
        `The saved check uses ${previousProvider}/${previousModel}. Generate a new check with ${this.providerId()}/${this.model()}.`,
      );
      return;
    }
    const contextPackage = this.#state.context;
    if (!(await this.providerReady())) {
      this.showError(`Configure ${this.providerId()} before generating a question.`);
      return;
    }
    const previousOperation = this.#operationController;
    this.#operationController = undefined;
    previousOperation?.abort();
    this.#refreshGeneration += 1;
    const operationController = new AbortController();
    this.#operationController = operationController;
    this.#state = {
      ...this.#state,
      busy: "Generating one evidence-grounded question",
      error: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const { identity, repositoryPolicy } =
        await this.captureCandidateIdentityAndPolicy(api);
      if (identity.changeId !== contextPackage.changeId) {
        await this.refreshAnalysis();
        throw new Error(
          "The Change Set moved. Review the refreshed exact snapshot.",
        );
      }
      const consent = await api.checkRemoteProviderConsent(
        identity.repositoryRoot,
        contextPackage.provider,
        repositoryPolicy,
        contextPackage,
      );
      this.#state = { ...this.#state, contextConsentRequired: !consent.valid };
      if (!consent.valid && !consentApproved) {
        throw new Error(
          "Remote-context consent changed. Review the refreshed payload and approve it again.",
        );
      }
      if (!consent.valid) {
        await api.saveRemoteProviderConsent(
          identity.repositoryRoot,
          contextPackage.provider,
          repositoryPolicy,
          new Date(),
          contextPackage,
        );
      }
      this.#state = { ...this.#state, contextConsentRequired: false };
      this.postState();
      const provider = await createConfiguredProvider(
        api,
        this.context,
        contextPackage.model,
        operationController.signal,
      );
      let question: UnderstandingQuestion;
      let questions: readonly UnderstandingQuestion[];
      let savedSession;
      let replacementSource: ActiveCheckSession | undefined;
      const requiredQuestionTarget = api.requiredBlockingQuestionsForRisk(
        repositoryPolicy.enforcement,
        contextPackage.risk.level,
      );
      if (replaceCurrent) {
        const existing = await api.loadActiveCheck(identity.repositoryRoot);
        replacementSource = existing;
        api.assertActiveCheckMatchesChange(existing, identity);
        if (existing.question.type !== "free_text") {
          throw new Error("Only open-ended questions can be replaced.");
        }
        const reviewConceptId = existing.question.reviewConceptId;
        if ((existing.replacementCount ?? 0) >= 1) {
          throw new Error(
            "This check's one question replacement has already been used. Report the issue or use a one-use bypass if the check is genuinely invalid.",
          );
        }
        const existingQuestions = existing.questions ?? [existing.question];
        const currentIndex = existingQuestions.findIndex(
          (candidate) => candidate.id === existing.question.id,
        );
        const reviewConcept = existing.reviewPlan?.concepts.find(
          (concept) => concept.id === reviewConceptId,
        );
        question = await api.generateUnderstandingQuestion(
          contextPackage,
          provider,
          {
            knowledgeArea: existing.question.knowledgeArea,
            ordinal: Math.max(1, currentIndex + 1),
            total: existingQuestions.length,
            priorQuestions: existingQuestions
              .filter((candidate) => candidate.id !== existing.question.id)
              .map((candidate) => candidate.question),
            ...(existing.thesis === undefined ? {} : { thesis: existing.thesis }),
            ...(reviewConcept === undefined ? {} : { reviewConcept }),
          },
        );
        if (!question.blocking) {
          throw new Error(
            "The proposed replacement was not supported strongly enough to remain required. The report was saved, but the current question was not replaced.",
          );
        }
        if (
          (question.confidence ?? 1) < (existing.question.confidence ?? 1)
        ) {
          throw new Error(
            "The proposed replacement has weaker evidence confidence than the reported question. The report was saved, but the question was not replaced.",
          );
        }
        question = api.FreeTextQuestionSchema.parse({
          ...question,
          critical: existing.question.critical || question.critical,
        });
        questions = existingQuestions.map((candidate) =>
          candidate.id === existing.question.id ? question : candidate,
        );
        questions = api.ensureQuestionSetMeetsBlockingTarget(
          contextPackage,
          questions,
          requiredQuestionTarget,
        );
        if (!existing.reviewPlan) throw new Error("Prepare a fresh behavior review before replacing a question.");
        await api.assertQuestionSetQuality(contextPackage, existing.reviewPlan, questions.map(q => api.FreeTextQuestionSchema.parse(q)), provider);
        const { evaluation: _evaluation, ...withoutEvaluation } = existing;
        savedSession = api.ActiveCheckSessionSchema.parse({
          ...withoutEvaluation,
          question,
          questions,
          questionStyleVersion: api.CURRENT_QUESTION_STYLE_VERSION,
          replacementCount: 1,
          questionEvaluations: existing.questionEvaluations?.filter(
            (candidate) => candidate.questionId !== existing.question.id,
          ),
        });
      } else {
        this.#state = {
          ...this.#state,
          busy: "Building the Change Thesis",
        };
        this.postState();
        const thesis = await api.generateChangeThesis(contextPackage, provider);
        const changeBrief = api.buildChangeBrief(contextPackage, thesis);
        const reviewPlan = api.buildReviewPlan(
          contextPackage,
          thesis,
          requiredQuestionTarget,
        );
        questions = await api.generateUnderstandingQuestionSet(
          contextPackage,
          provider,
          thesis,
          requiredQuestionTarget,
          reviewPlan,
        );
        questions = api.ensureQuestionSetMeetsBlockingTarget(
          contextPackage,
          questions,
          requiredQuestionTarget,
        );
        const firstQuestion = questions[0];
        if (firstQuestion === undefined) {
          throw new Error("No Understanding Check was generated.");
        }
        question = firstQuestion;
        savedSession = api.ActiveCheckSessionSchema.parse({
          version: 1,
          identity,
          context: contextPackage,
          thesis,
          changeBrief,
          reviewPlan,
          question,
          questions,
          questionStyleVersion: api.CURRENT_QUESTION_STYLE_VERSION,
          questionSetId: randomUUID(),
          createdAt: new Date().toISOString(),
          replacementCount: 0,
        });
      }
      if (operationController.signal.aborted) {
        throw new Error("The CruxCue request was cancelled. No result was saved.");
      }
      await api.saveActiveCheck(identity.repositoryRoot, savedSession);
      if (!replaceCurrent) {
        this.#leftMainViewForCurrentCheck = false;
        await api
          .recordWorkflowStarted(identity.repositoryRoot, savedSession, "vscode")
          .catch(() => undefined);
      }
      if (replacementSource !== undefined && feedbackEventId !== undefined) {
        await api.recordQuestionReplacement(
          identity.repositoryRoot,
          replacementSource,
          question,
          feedbackEventId,
        );
      }
      const blockingQuestions = questions.filter(
        (candidate) => candidate.blocking,
      );
      const blockingQuestionIds = new Set(
        blockingQuestions.map((candidate) => candidate.id),
      );
      this.#state = {
        ...this.#state,
        phase: "question",
        busy: null,
        error: null,
        contextConsentRequired: false,
        thesis: savedSession.thesis ?? null,
        changeBrief: savedSession.changeBrief ?? null,
        questionPurpose: savedSession.reviewPlan?.concepts.find(c => c.id === (savedSession.question.type === "free_text" ? savedSession.question.reviewConceptId : undefined))?.finding?.consequence ?? null,
        question,
        evaluation: null,
        receipt: null,
        attemptCount: 0,
        hintLevel: null,
        requiresRestatement: false,
        questionNumber:
          questions.findIndex((candidate) => candidate.id === question.id) + 1,
        questionTotal: questions.length,
        requiredQuestionNumber: question.blocking
          ? blockingQuestions.findIndex(
              (candidate) => candidate.id === question.id,
            ) + 1
          : 0,
        blockingQuestionTotal: blockingQuestionIds.size,
        requiredQuestionTarget,
        passedQuestions: savedSession.questionEvaluations?.filter(
          (candidate) =>
            candidate.result.passed &&
            blockingQuestionIds.has(candidate.questionId),
        ).length ?? 0,
        replacementCount: savedSession.replacementCount ?? 0,
        rephraseCount: 0,
        originalQuestionWording: null,
        questionExplanation: null,
        draft: null,
        notice: null,
        revision: null,
      };
    } catch (error) {
      if (this.#operationController !== operationController) return;
      this.#state = {
        ...this.#state,
        busy: null,
        error: errorMessage(error),
      };
    }
    if (this.#operationController === operationController) {
      this.#operationController = undefined;
    }
    this.postState();
  }

  private async saveDraft(
    questionId: string,
    draftType: "free_text" | "structured",
    answer?: string,
    answerIds?: readonly string[],
  ): Promise<void> {
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      const updatedAt = new Date().toISOString();
      const draft =
        draftType === "free_text"
          ? {
              questionId,
              type: "free_text" as const,
              answer: answer ?? "",
              updatedAt,
            }
          : {
              questionId,
              type: "structured" as const,
              answerIds: [...(answerIds ?? [])],
              updatedAt,
            };
      const updated = api.saveQuestionDraft(session, draft);
      await api.saveActiveCheck(identity.repositoryRoot, updated);
      if (this.#state.question?.id === questionId) {
        this.#state = {
          ...this.#state,
          draft:
            draft.type === "free_text"
              ? { type: "free_text", answer: draft.answer }
              : { type: "structured", answerIds: draft.answerIds },
        };
      }
    } catch {
      // A moving Change Set makes an old draft stale; the next refresh explains it.
    }
  }

  private async showPreviousQuestion(): Promise<void> {
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      const questions = session.questions ?? [session.question];
      const currentIndex = questions.findIndex(
        (question) => question.id === session.question.id,
      );
      const passed = new Set(
        (session.questionEvaluations ?? [])
          .filter((evaluation) => evaluation.result.passed)
          .map((evaluation) => evaluation.questionId),
      );
      const previous = questions
        .slice(0, Math.max(0, currentIndex))
        .reverse()
        .find((question) => passed.has(question.id));
      if (previous === undefined) return;
      await api.saveActiveCheck(
        identity.repositoryRoot,
        api.selectCheckQuestion(session, previous.id),
      );
      await this.refreshAnalysis();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }

  private async submitAnswer(answer: string): Promise<void> {
    if (answer.trim().length === 0) {
      this.showError("Write an answer before submitting it.");
      return;
    }
    if (
      this.#state.context !== null &&
      (this.#state.context.provider !== this.providerId() ||
        this.#state.context.model !== this.model())
    ) {
      const previousProvider = this.#state.context.provider;
      const previousModel = this.#state.context.model;
      await this.refreshAnalysis();
      this.showError(
        `This question uses ${previousProvider}/${previousModel} and cannot be evaluated with ${this.providerId()}/${this.model()}. Generate a new check, then answer it.`,
      );
      return;
    }
    if (!(await this.providerReady())) {
      this.showError(`Configure ${this.providerId()} before evaluating an answer.`);
      return;
    }
    await this.saveDraft(
      this.#state.question?.id ?? "",
      "free_text",
      answer,
    );
    const previousOperation = this.#operationController;
    this.#operationController = undefined;
    previousOperation?.abort();
    this.#refreshGeneration += 1;
    const operationController = new AbortController();
    this.#operationController = operationController;
    this.#state = {
      ...this.#state,
      busy: "Evaluating the explanation against required concepts",
      error: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      if (session.question.type !== "free_text") {
        throw new Error("The active check expects a structured answer.");
      }
      const provider = await createConfiguredProvider(
        api,
        this.context,
        session.context.model,
        operationController.signal,
      );
      const rawEvaluation = await api.evaluateUnderstandingAnswer(
        session.context,
        session.question,
        answer,
        provider,
      );
      if (operationController.signal.aborted) {
        throw new Error("The CruxCue request was cancelled. No result was saved.");
      }
      await this.completeAnswer(rawEvaluation, {
        type: "free_text",
        answer: answer.trim(),
      });
    } catch (error) {
      if (this.#operationController !== operationController) return;
      this.#state = {
        ...this.#state,
        busy: null,
        error: errorMessage(error),
      };
      this.postState();
    }
    if (this.#operationController === operationController) {
      this.#operationController = undefined;
    }
  }

  private async continueQuestion(): Promise<void> {
    this.#state = {
      ...this.#state,
      busy: "Opening the next required question",
      error: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, identity] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentity(api),
      ]);
      api.assertActiveCheckMatchesChange(session, identity);
      const continuedSession = api.continueToNextQuestion(session);
      await api.saveActiveCheck(identity.repositoryRoot, continuedSession);
      const questions = continuedSession.questions ?? [continuedSession.question];
      const blockingQuestions = questions.filter(
        (candidate) => candidate.blocking,
      );
      const blockingQuestionIds = new Set(
        blockingQuestions.map((candidate) => candidate.id),
      );
      const continuedDraft = continuedSession.drafts?.find(
        (draft) => draft.questionId === continuedSession.question.id,
      );
      this.#state = {
        ...this.#state,
        phase: "question",
        busy: null,
        error: null,
        question: continuedSession.question,
        evaluation: null,
        receipt: null,
        attemptCount:
          continuedSession.attempts?.filter(
            (attempt) =>
              attempt.result.questionId === continuedSession.question.id,
          ).length ?? 0,
        hintLevel: null,
        requiresRestatement: false,
        questionNumber:
          questions.findIndex(
            (candidate) => candidate.id === continuedSession.question.id,
          ) + 1,
        questionTotal: questions.length,
        requiredQuestionNumber: blockingQuestions.findIndex(
          (candidate) => candidate.id === continuedSession.question.id,
        ) + 1,
        blockingQuestionTotal: blockingQuestionIds.size,
        passedQuestions:
          continuedSession.questionEvaluations?.filter(
            (candidate) =>
              candidate.result.passed &&
              blockingQuestionIds.has(candidate.questionId),
          ).length ?? 0,
        replacementCount: continuedSession.replacementCount ?? 0,
        rephraseCount:
          continuedSession.questionRephrases?.find(
            (entry) => entry.questionId === continuedSession.question.id,
          )?.count ?? 0,
        originalQuestionWording: (() => {
          const rephrase = continuedSession.questionRephrases?.find(
            (entry) => entry.questionId === continuedSession.question.id,
          );
          return rephrase !== undefined &&
            rephrase.originalQuestion !== continuedSession.question.question
            ? rephrase.originalQuestion
            : null;
        })(),
        questionExplanation:
          continuedSession.questionExplanations?.find(
            (entry) => entry.questionId === continuedSession.question.id,
          )?.explanation ?? null,
        draft:
          continuedDraft === undefined
            ? null
            : continuedDraft.type === "free_text"
              ? { type: "free_text", answer: continuedDraft.answer }
              : { type: "structured", answerIds: continuedDraft.answerIds },
        notice: null,
      };
    } catch (error) {
      this.#state = {
        ...this.#state,
        busy: null,
        error: errorMessage(error),
      };
    }
    this.postState();
  }

  private async completeAnswer(
    rawEvaluation: AnswerEvaluation,
    submission: AnswerSubmission,
  ): Promise<void> {
    const api = await this.api();
    const workingDirectory = this.workingDirectory();
    const [session, identity] = await Promise.all([
      api.loadActiveCheck(workingDirectory),
      this.captureCandidateIdentity(api),
    ]);
    api.assertActiveCheckMatchesChange(session, identity);
    if (session.question.id !== rawEvaluation.questionId) {
      throw new Error("The active question changed before the answer was saved.");
    }
    const recorded = api.recordAnswerAttempt(
      session,
      rawEvaluation,
      new Date().toISOString(),
      { submission },
    );
    const evaluation = recorded.evaluation;
    const evaluatedSession = recorded.session;
    await api.saveActiveCheck(identity.repositoryRoot, evaluatedSession);
    await api
      .recordLearningAttempt(identity.repositoryRoot, session, recorded)
      .catch(() => undefined);
    const learningProfile = await api.buildLearningProfile(
      identity.repositoryRoot,
    ).catch(() => this.#state.learningProfile);
    const questions = evaluatedSession.questions ?? [evaluatedSession.question];
    const blockingQuestions = questions.filter(
      (candidate) => candidate.blocking,
    );
    const blockingQuestionIds = new Set(
      blockingQuestions.map((candidate) => candidate.id),
    );
    const passedQuestions =
      evaluatedSession.questionEvaluations?.filter(
        (candidate) =>
          candidate.result.passed &&
          blockingQuestionIds.has(candidate.questionId),
      ).length ?? 0;
    const currentDraft = evaluatedSession.drafts?.find(
      (draft) => draft.questionId === evaluatedSession.question.id,
    );
    this.#state = {
      ...this.#state,
      phase: recorded.completed
        ? "passed"
        : evaluation.passed
          ? "question_passed"
          : "failed",
      busy: null,
      error: null,
      question: evaluatedSession.question,
      evaluation: recorded.advancedToNextQuestion ? null : evaluation,
      receipt: null,
      attemptCount:
        evaluatedSession.attempts?.filter(
          (attempt) =>
            attempt.result.questionId === evaluatedSession.question.id,
        ).length ?? 0,
      hintLevel: recorded.advancedToNextQuestion
        ? null
        : (recorded.hintLevel ?? null),
      requiresRestatement:
        !recorded.advancedToNextQuestion && recorded.requiresRestatement,
      questionNumber:
        questions.findIndex(
          (candidate) => candidate.id === evaluatedSession.question.id,
        ) + 1,
      questionTotal: questions.length,
      requiredQuestionNumber: evaluatedSession.question.blocking
        ? blockingQuestions.findIndex(
            (candidate) => candidate.id === evaluatedSession.question.id,
          ) + 1
        : 0,
      blockingQuestionTotal: blockingQuestionIds.size,
      passedQuestions,
      completedAnswers: completedAnswerViews(evaluatedSession),
      replacementCount: evaluatedSession.replacementCount ?? 0,
      rephraseCount:
        evaluatedSession.questionRephrases?.find(
          (entry) => entry.questionId === evaluatedSession.question.id,
        )?.count ?? 0,
      originalQuestionWording: (() => {
        const rephrase = evaluatedSession.questionRephrases?.find(
          (entry) => entry.questionId === evaluatedSession.question.id,
        );
        return rephrase !== undefined &&
          rephrase.originalQuestion !== evaluatedSession.question.question
          ? rephrase.originalQuestion
          : null;
      })(),
      questionExplanation:
        evaluatedSession.questionExplanations?.find(
          (entry) => entry.questionId === evaluatedSession.question.id,
        )?.explanation ?? null,
      learningProfile,
      draft:
        currentDraft === undefined
          ? null
          : currentDraft.type === "free_text"
            ? { type: "free_text", answer: currentDraft.answer }
            : { type: "structured", answerIds: currentDraft.answerIds },
      notice: recorded.advancedToNextQuestion
        ? `Question ${passedQuestions} passed. The next question is ready.`
        : evaluation.passed
          ? "Understanding Check passed. Verifying this exact Change Set…"
          : null,
    };
    if (recorded.completed) {
      await this.issueReceipt();
      return;
    }
    this.onGateChanged();
    this.postState();
  }

  private async issueReceipt(): Promise<void> {
    this.#state = { ...this.#state, busy: "Issuing local receipt", error: null };
    this.postState();
    try {
      const api = await this.api();
      const workingDirectory = this.workingDirectory();
      const [session, candidate, key] = await Promise.all([
        api.loadActiveCheck(workingDirectory),
        this.captureCandidateIdentityAndPolicy(api),
        api.loadOrCreateSigningKey(workingDirectory),
      ]);
      const { identity, repositoryPolicy } = candidate;
      api.assertActiveCheckMatchesChange(session, identity);
      const receipt = api.issueVerificationReceipt(session, identity, key, {
        toolVersion: PRODUCT_INFO.version,
        policy: repositoryPolicy.enforcement,
        createdAt: session.evaluation!.evaluatedAt,
      });
      const evidence = api.createUnderstandingEvidence(session, receipt, key);
      await Promise.all([
        api.saveVerificationReceipt(identity.repositoryRoot, receipt),
        api.saveUnderstandingEvidence(identity.repositoryRoot, evidence),
      ]);
      await api
        .recordWorkflowCompleted(
          identity.repositoryRoot,
          session,
          "vscode",
          !this.#leftMainViewForCurrentCheck,
          new Date(receipt.createdAt),
        )
        .catch(() => undefined);
      this.#state = {
        ...this.#state,
        phase: "verified",
        busy: null,
        error: null,
        receipt,
        gateState: "valid",
        notice: "Understanding Check passed. This Change Set is ready to commit.",
      };
      this.onGateChanged();
    } catch (error) {
      this.#state = {
        ...this.#state,
        busy: null,
        error: errorMessage(error),
      };
    }
    this.postState();
  }

  private async commitReviewedChanges(): Promise<void> {
    this.#state = {
      ...this.#state,
      busy: "Validating the exact reviewed Change Set",
      error: null,
    };
    this.postState();
    try {
      const api = await this.api();
      const status =
        this.#selectedPaths === undefined
          ? await api.checkWorkingTreeReceiptStatus(this.workingDirectory())
          : await this.withCandidateIndex(
              api,
              async ({ repositoryRoot, environment }) => {
                const [analysis, policy] = await Promise.all([
                  api.analyzeStagedChanges(repositoryRoot, { environment }),
                  api.loadRepositoryPolicy(repositoryRoot, { environment }),
                ]);
                return await api.checkReceiptStatusForAnalysis(analysis, policy);
              },
            );
      if (status.state !== "valid" && status.state !== "not_required") {
        throw new Error(
          "The reviewed Change Set is no longer ready. Refresh CruxCue before committing.",
        );
      }
      const message = await vscode.window.showInputBox({
        title: "Commit verified CruxCue Change Set",
        prompt:
          "This commit contains exactly the verified unstaged changes. Existing staged changes stay staged and are ignored.",
        ignoreFocusOut: true,
        validateInput: (value) =>
          value.trim().length === 0 ? "Enter a commit message." : undefined,
      });
      if (message === undefined) {
        this.#state = { ...this.#state, busy: null };
        this.postState();
        return;
      }
      if (this.#selectedRegions !== undefined) {
        await api.commitSelectedWorkingTreeRegions(
          this.workingDirectory(),
          this.#selectedRegions,
          status.identity.changeId,
          message,
        );
      } else {
        const selectedPaths = this.#selectedPaths ?? this.#state.analysis?.changedFiles;
        if (selectedPaths === undefined || selectedPaths.length === 0) {
          throw new Error("There are no verified unstaged changes to commit.");
        }
        await api.commitSelectedWorkingTreeChangeSet(
          this.workingDirectory(),
          selectedPaths,
          status.identity.changeId,
          message,
        );
      }
      await this.refreshAnalysis();
    } catch (error) {
      this.showError(errorMessage(error));
    }
  }
}

function focusedWebviewHtml(scriptNonce: string): string {
  const csp = [
    "default-src 'none'",
    `style-src 'nonce-${scriptNonce}'`,
    `script-src 'nonce-${scriptNonce}'`,
  ].join("; ");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>CruxCue</title>
  <style nonce="${scriptNonce}">
    :root {
      color-scheme: light dark;
      --bg: var(--vscode-editor-background);
      --fg: var(--vscode-editor-foreground);
      --muted: var(--vscode-descriptionForeground);
      --line: var(--vscode-panel-border, color-mix(in srgb, var(--fg) 16%, transparent));
      --soft: var(--vscode-sideBar-background, color-mix(in srgb, var(--bg) 94%, var(--fg) 6%));
      --input: var(--vscode-input-background, var(--bg));
      --accent: var(--vscode-button-background, #0e639c);
      --accent-fg: var(--vscode-button-foreground, #fff);
      --good: var(--vscode-testing-iconPassed, #73c991);
      --bad: var(--vscode-testing-iconFailed, #f14c4c);
      --warn: var(--vscode-editorWarning-foreground, #cca700);
      --font: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      --mono: var(--vscode-editor-font-family, "SFMono-Regular", Consolas, monospace);
    }
    * { box-sizing: border-box; }
    body { margin: 0; color: var(--fg); background: var(--bg); font: 13px/1.55 var(--font); }
    button, textarea, select, input { font: inherit; }
    button:focus-visible, textarea:focus-visible, select:focus-visible, input:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder, var(--accent)); outline-offset: 2px; }
    .page { width: min(920px, 100%); margin: 0 auto; padding: 28px clamp(18px, 5vw, 58px) 112px; }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 18px; padding-bottom: 20px; border-bottom: 1px solid var(--line); }
    .brand { font-weight: 700; letter-spacing: .01em; }
    .top-actions { display: flex; align-items: center; gap: 12px; }
    .icon-button { display: inline-grid; place-items: center; width: 34px; height: 34px; padding: 0; border-radius: 50%; font-size: 17px; line-height: 1; }
    .status { display: inline-flex; align-items: center; gap: 8px; color: var(--muted); font-weight: 600; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--warn); box-shadow: 0 0 0 4px color-mix(in srgb, var(--warn) 12%, transparent); }
    .dot.good { background: var(--good); box-shadow: 0 0 0 4px color-mix(in srgb, var(--good) 12%, transparent); }
    .summary { padding: 30px 0 18px; }
    .eyebrow { margin: 0 0 5px; color: var(--muted); font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .summary h1 { margin: 0 0 7px; font-size: 20px; line-height: 1.35; font-weight: 650; }
    .meta { display: flex; flex-wrap: wrap; gap: 8px 18px; color: var(--muted); }
    .risk { text-transform: capitalize; }
    .staged-ignored { padding: 1px 7px; border: 1px solid var(--line); border-radius: 999px; background: var(--soft); }
    .brief { margin: 12px 0 30px; border: 1px solid var(--line); border-radius: 5px; background: color-mix(in srgb, var(--soft) 55%, transparent); }
    .brief-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 12px 15px; cursor: pointer; list-style: none; }
    .brief-head::-webkit-details-marker { display: none; }
    .brief[open] .brief-head { border-bottom: 1px solid var(--line); }
    .brief-title { display: flex; align-items: baseline; gap: 10px; font-size: 13px; font-weight: 650; }
    .brief-toggle { color: var(--vscode-textLink-foreground, #4daafc); font-size: 11px; }
    .brief-toggle::after { content: 'Show'; }
    .brief[open] .brief-toggle::after { content: 'Hide'; }
    .brief-origin { color: var(--muted); font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
    .brief-grid { display: grid; grid-template-columns: 1fr 1fr; }
    .brief-item { min-width: 0; padding: 13px 15px; border-bottom: 1px solid var(--line); }
    .brief-item:nth-child(odd) { border-right: 1px solid var(--line); }
    .brief-item.wide { grid-column: 1 / -1; border-right: 0; }
    .brief-item:last-child { border-bottom: 0; }
    .brief-item b { display: block; margin-bottom: 3px; color: var(--muted); font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
    .brief-item p { margin: 0; }
    .brief-item ul { margin: 0; padding-left: 17px; }
    .notice, .error, .feedback { margin: 0 0 18px; padding: 11px 13px; border-left: 3px solid var(--accent); background: var(--soft); }
    .error { border-color: var(--bad); }
    .feedback.fail { border-color: var(--bad); }
    .feedback.pass { border-color: var(--good); }
    .feedback h3 { margin: 0 0 4px; font-size: 13px; }
    .feedback p { margin: 4px 0; }
    .explanation { margin: 0 0 24px; padding: 15px 16px; border-left: 3px solid var(--accent); border-radius: 0 4px 4px 0; background: var(--soft); }
    .explanation h3 { margin: 0 0 7px; font-size: 13px; }
    .explanation p { margin: 5px 0; line-height: 1.55; }
    .explanation .restate { margin-top: 10px; color: var(--muted); font-size: 11px; }
    .question-head { display: flex; justify-content: space-between; gap: 16px; margin: 22px 0 12px; color: var(--muted); }
    .question-head strong { color: var(--fg); }
    progress { display: block; width: 100%; height: 4px; margin: 0 0 28px; accent-color: var(--accent); }
    .question { max-width: 820px; margin: 0 0 24px; font: 600 clamp(22px, 3vw, 27px)/1.38 var(--font); letter-spacing: -.01em; }
    .matter { margin: 0 0 22px; padding: 13px 15px; border-radius: 4px; background: var(--soft); }
    .matter b, .evidence-title, .answer-title { display: block; margin-bottom: 4px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; }
    .evidence { margin-bottom: 28px; }
    .evidence-links { display: flex; flex-wrap: wrap; gap: 7px; }
    button { border: 1px solid var(--line); border-radius: 3px; padding: 8px 12px; color: var(--fg); background: var(--soft); cursor: pointer; }
    button:hover:not(:disabled) { background: var(--vscode-list-hoverBackground, var(--soft)); }
    button.primary { min-width: 180px; color: var(--accent-fg); background: var(--accent); border-color: var(--accent); font-weight: 650; }
    button.link { padding: 3px 0; border: 0; color: var(--vscode-textLink-foreground, #4daafc); background: transparent; }
    button.evidence-link { padding: 6px 9px; color: var(--vscode-textLink-foreground, #4daafc); background: transparent; font: 11px/1.4 var(--mono); }
    button:disabled { opacity: .5; cursor: default; }
    .answer { padding-top: 22px; border-top: 1px solid var(--line); }
    .answer-help { margin: 0 0 10px; color: var(--muted); }
    textarea { width: 100%; min-height: 180px; resize: vertical; padding: 12px; color: var(--fg); background: var(--input); border: 1px solid var(--vscode-input-border, var(--line)); border-radius: 4px; line-height: 1.55; }
    fieldset { margin: 0; padding: 0; border: 0; }
    .choices { display: grid; gap: 9px; }
    .choice { display: grid; grid-template-columns: auto 1fr; gap: 11px; padding: 12px; border: 1px solid var(--line); border-radius: 4px; background: var(--soft); cursor: pointer; }
    .choice:has(input:checked) { border-color: var(--accent); box-shadow: inset 3px 0 var(--accent); }
    .choice input { margin-top: 4px; }
    .order { display: grid; grid-template-columns: 74px 1fr; gap: 10px; align-items: center; margin-bottom: 9px; padding: 10px; border: 1px solid var(--line); background: var(--soft); }
    .order select { width: 100%; padding: 6px; color: var(--fg); background: var(--input); border: 1px solid var(--line); }
    .autosave { margin-top: 7px; color: var(--muted); font-size: 11px; }
    .answers-review { margin-top: 26px; border: 1px solid var(--line); border-radius: 5px; background: color-mix(in srgb, var(--soft) 45%, transparent); overflow: hidden; }
    .answers-review > summary { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 15px 17px; cursor: pointer; font-weight: 650; list-style: none; }
    .answers-review > summary::-webkit-details-marker { display: none; }
    .answers-review > summary::after { content: '⌄'; color: var(--muted); font-size: 16px; transition: transform .16s ease; }
    .answers-review[open] > summary::after { transform: rotate(180deg); }
    .answers-count { color: var(--muted); font-size: 11px; font-weight: 500; }
    .answers-list { counter-reset: saved-answer; border-top: 1px solid var(--line); }
    .saved-answer { position: relative; padding: 18px 18px 18px 56px; counter-increment: saved-answer; }
    .saved-answer + .saved-answer { border-top: 1px solid var(--line); }
    .saved-answer::before { content: counter(saved-answer, decimal-leading-zero); position: absolute; top: 19px; left: 18px; color: var(--muted); font: 10px/1.5 var(--mono); }
    .saved-question { margin: 0 0 9px; font-weight: 650; line-height: 1.45; }
    .saved-answer-text { margin: 0; color: var(--muted); line-height: 1.6; white-space: pre-wrap; }
    .secondary-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin-top: 14px; }
    .question-tools { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 14px; }
    .setup { margin-top: 30px; padding: 22px; border: 1px solid var(--line); border-radius: 5px; background: var(--soft); }
    .setup h2 { margin: 0 0 7px; font-size: 18px; }
    .setup p { margin: 7px 0 18px; color: var(--muted); }
    .facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px; margin: 15px 0; background: var(--line); border: 1px solid var(--line); }
    .fact { padding: 12px; background: var(--bg); }
    .fact b { display: block; font-size: 16px; }
    .fact span { color: var(--muted); font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
    .technical { margin-top: 34px; border-top: 1px solid var(--line); }
    .technical > summary { padding: 16px 0; color: var(--muted); cursor: pointer; font-weight: 600; }
    .technical-body { display: grid; gap: 12px; padding-bottom: 16px; }
    .tech-card { padding: 14px; border: 1px solid var(--line); border-radius: 4px; }
    .tech-card h3 { margin: 0 0 8px; font-size: 13px; }
    .tech-card p { margin: 5px 0; }
    .tech-card details { margin-top: 9px; }
    .tech-card summary { color: var(--muted); cursor: pointer; }
    .files { margin: 8px 0 0; padding-left: 19px; }
    .files li { margin: 4px 0; overflow-wrap: anywhere; font-family: var(--mono); font-size: 11px; }
    pre { max-height: 260px; overflow: auto; padding: 11px; background: var(--vscode-textCodeBlock-background, #111); font: 11px/1.5 var(--mono); white-space: pre-wrap; }
    code.hash { overflow-wrap: anywhere; color: var(--muted); font-family: var(--mono); font-size: 10px; }
    .actionbar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 10; border-top: 1px solid var(--line); background: color-mix(in srgb, var(--bg) 96%, transparent); backdrop-filter: blur(10px); }
    .actionbar-inner { width: min(920px, 100%); min-height: 72px; margin: 0 auto; padding: 12px clamp(18px, 5vw, 58px); display: flex; align-items: center; justify-content: space-between; gap: 14px; }
    .action-copy { color: var(--muted); font-size: 11px; }
    .action-copy b { display: block; color: var(--fg); font-size: 12px; }
    .actions { display: flex; align-items: center; gap: 9px; }
    .spinner { display: inline-block; animation: spin 1s linear infinite; }
    .settings-view { padding: 28px 0 10px; }
    .settings-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; margin-bottom: 24px; }
    .settings-heading h1 { margin: 3px 0 5px; font-size: 24px; letter-spacing: -.02em; }
    .settings-heading p { margin: 0; color: var(--muted); }
    .provider-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 22px; }
    .provider-card { position: relative; min-height: 154px; padding: 18px; text-align: left; border-radius: 6px; background: var(--soft); }
    .provider-card.selected { border-color: var(--accent); box-shadow: inset 3px 0 0 var(--accent); }
    .provider-card h2 { margin: 5px 0 5px; font-size: 17px; }
    .provider-card p { margin: 0 0 15px; color: var(--muted); }
    .provider-card .provider-label { color: var(--muted); font-size: 10px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
    .provider-card.selected .provider-label { color: var(--vscode-textLink-foreground, #4daafc); }
    .connection { display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 600; }
    .connection::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--bad); }
    .connection.connected::before { background: var(--good); }
    .settings-section { margin-top: 14px; border: 1px solid var(--line); border-radius: 6px; background: color-mix(in srgb, var(--soft) 50%, transparent); overflow: hidden; }
    .settings-section-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 16px; border-bottom: 1px solid var(--line); }
    .settings-section-head h2 { margin: 0; font-size: 13px; }
    .settings-section-body { padding: 16px; }
    .setting-line { display: flex; align-items: center; justify-content: space-between; gap: 18px; }
    .setting-line strong { display: block; }
    .setting-line p { margin: 2px 0 0; color: var(--muted); font-size: 11px; }
    .model-pill { flex: 0 0 auto; padding: 4px 8px; border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font: 10px/1.4 var(--mono); }
    .connection-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    .advanced { margin-top: 14px; border: 1px solid var(--line); border-radius: 6px; }
    .advanced > summary { display: flex; justify-content: space-between; padding: 14px 16px; color: var(--fg); font-weight: 650; }
    .advanced > summary span { color: var(--muted); font-size: 11px; font-weight: 400; }
    .advanced[open] > summary { border-bottom: 1px solid var(--line); }
    .advanced-body { display: grid; gap: 16px; padding: 17px 16px; }
    .field { display: grid; gap: 6px; }
    .field label, .field-title { font-weight: 650; font-size: 12px; }
    .field small { color: var(--muted); }
    .field input[type='text'], .field input[type='number'], .field textarea { width: 100%; min-height: auto; padding: 9px 10px; color: var(--fg); background: var(--input); border: 1px solid var(--vscode-input-border, var(--line)); border-radius: 4px; font: 12px/1.45 var(--mono); }
    .field textarea { min-height: 76px; resize: vertical; }
    .toggle-row { display: flex; align-items: flex-start; gap: 10px; }
    .toggle-row input { margin-top: 3px; accent-color: var(--accent); }
    .settings-footer { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; padding-top: 4px; }
    .settings-notice { margin-bottom: 14px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (max-width: 650px) { .page { padding-top: 18px; } .top, .actionbar-inner, .settings-heading, .setting-line { align-items: flex-start; } .actionbar-inner, .settings-heading, .setting-line { flex-direction: column; } .actions, .actions .primary { width: 100%; } .facts, .brief-grid, .provider-grid { grid-template-columns: 1fr; } .brief-item:nth-child(odd) { border-right: 0; } .question { font-size: 22px; } }
    @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
  </style>
</head>
<body>
  <main class="page">
    <header class="top"><div class="brand">CruxCue</div><div class="top-actions"><div id="status" class="status"><span class="dot"></span><span>Preparing questions…</span></div><button class="icon-button" data-action="open-settings" title="CruxCue settings" aria-label="Open CruxCue settings">⚙</button></div></header>
    <div id="app" aria-live="polite"></div>
  </main>
  <div id="actionbar"></div>
  <script nonce="${scriptNonce}">
    const vscode = acquireVsCodeApi();
    const app = document.getElementById('app');
    const actionbar = document.getElementById('actionbar');
    const status = document.getElementById('status');
    let state = null;
    let draftTimer = null;
    let activeView = 'workflow';
    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[char]));
    const sentence = (value, fallback) => { const text = String(value || fallback || '').trim(); const first = text.match(/^.*?[.!?](?:\\s|$)/)?.[0] || text; return first.length > 180 ? first.slice(0, 177).trimEnd() + '…' : first; };
    const blockingTotal = (s) => Math.max(s.blockingQuestionTotal || 0, s.requiredQuestionTarget || 0);
    const emptyChangeSet = (s) => s.analysis && s.analysis.changedFiles.length === 0;
    const stagedOnly = (s) => emptyChangeSet(s) && s.unstagedFileCount === 0 && s.ignoredStagedFileCount > 0;
    const emptyLabel = (s) => s.selectedPathCount === null ? 'No unstaged changes' : 'No selected changes';
    const setStatus = (s) => {
      let label = 'Preparing questions…'; let good = false;
      if (s.preparationPaused) label = 'Question preparation stopped';
      else if (emptyChangeSet(s)) label = emptyLabel(s);
      else if (s.receipt || s.gateState === 'not_required') { label = 'Ready to commit'; good = true; }
      else if (s.question) { const total = blockingTotal(s); label = s.passedQuestions + ' of ' + total + ' passed'; }
      else if (s.analysis && !s.context) label = 'No supported context';
      else if (!s.hasApiKey) label = (s.context?.provider || 'AI provider') + ' setup needed';
      else if (s.context && s.contextConsentRequired) label = 'Privacy decision needed';
      else if (s.error && !s.busy) label = 'Question preparation failed';
      status.innerHTML = '<span class="dot ' + (good ? 'good' : '') + '"></span><span>' + esc(label) + '</span>';
    };
    const renderSettings = (s) => {
      const settings = s.settings;
      const openrouterSelected = settings.provider === 'openrouter';
      const codexSelected = settings.provider === 'codex';
      const automaticModel = openrouterSelected
        ? settings.openrouterModel === 'openai/gpt-5.6-terra' && settings.automaticFallback
        : settings.codexModel === 'default';
      const activeModel = openrouterSelected ? settings.openrouterModel : settings.codexModel;
      const notice = s.notice ? '<div class="notice settings-notice">' + esc(s.notice) + '</div>' : '';
      const error = s.error ? '<div class="error settings-notice" role="alert">' + esc(s.error) + '</div>' : '';
      const providerCard = (provider, title, description, connected, detail, selected) =>
        '<button class="provider-card ' + (selected ? 'selected' : '') + '" data-action="select-provider" data-provider="' + provider + '" aria-pressed="' + selected + '">' +
          '<span class="provider-label">' + (selected ? 'Selected connection' : 'Available connection') + '</span>' +
          '<h2>' + title + '</h2><p>' + description + '</p>' +
          '<span class="connection ' + (connected ? 'connected' : '') + '">' + esc(detail) + '</span>' +
        '</button>';
      return '<section class="settings-view">' +
        '<div class="settings-heading"><div><button class="link" data-action="close-settings">← Back to Change Set</button><h1>AI settings</h1><p>Choose how CruxCue prepares and evaluates your Understanding Checks.</p></div><button data-action="test-connections">Refresh status</button></div>' +
        notice + error +
        '<div class="provider-grid">' +
          providerCard('codex', 'Local Codex', 'Use the Codex installation and sign-in already available on this computer.', settings.codexConnected, settings.codexDetail, codexSelected) +
          providerCard('openrouter', 'OpenRouter API', 'Use your own OpenRouter key and choose from its compatible models.', settings.openrouterConnected, settings.openrouterDetail, openrouterSelected) +
        '</div>' +
        '<section class="settings-section"><div class="settings-section-head"><h2>Current connection</h2><span class="model-pill">' + esc(automaticModel ? 'Automatic · recommended' : activeModel) + '</span></div><div class="settings-section-body"><div class="setting-line"><div><strong>' + (codexSelected ? 'Local Codex' : 'OpenRouter API') + '</strong><p>' + (codexSelected ? 'CruxCue uses the local Codex CLI without reading or copying its credentials.' : 'The key is kept in VS Code SecretStorage and never written into the repository.') + '</p></div></div><div class="connection-actions">' +
          (openrouterSelected ? '<button class="primary" data-action="set-key">' + (settings.openrouterConnected ? 'Change API key' : 'Add API key') + '</button>' + (settings.openrouterConnected ? '<button data-action="remove-key">Remove key</button>' : '') : settings.codexConnected ? '<button class="primary" data-action="test-connections">Check local Codex</button>' : '<button class="primary" data-action="codex-login">Open Codex login</button><button data-action="test-connections">Check again</button>') +
        '</div></div></section>' +
        '<details class="advanced"><summary>Advanced settings <span>Models, fallback and runtime</span></summary><form id="ai-settings-form" class="advanced-body">' +
          '<div class="field"><label for="openrouter-model">OpenRouter primary model</label><input id="openrouter-model" name="openrouterModel" type="text" value="' + esc(settings.openrouterModel) + '"><small>The recommended default is openai/gpt-5.6-terra.</small></div>' +
          '<label class="toggle-row"><input id="automatic-fallback" name="automaticFallback" type="checkbox"' + (settings.automaticFallback ? ' checked' : '') + '><span><b>Automatic OpenRouter fallback</b><br><small>Try the models below in order. CruxCue never switches to local Codex automatically.</small></span></label>' +
          '<div class="field"><label for="fallback-models">OpenRouter fallback models</label><textarea id="fallback-models" name="fallbackModels" placeholder="One model ID per line">' + esc(settings.openrouterFallbackModels.join('\\n')) + '</textarea><small>Up to three model IDs. Structured-output and privacy requirements still apply.</small></div>' +
          '<div class="field"><label for="codex-model">Local Codex model</label><input id="codex-model" name="codexModel" type="text" value="' + esc(settings.codexModel) + '"><small>Use default to follow the model selected by Codex.</small></div>' +
          '<div class="field"><label for="codex-path">Codex executable</label><input id="codex-path" name="codexExecutablePath" type="text" value="' + esc(settings.codexExecutablePath) + '"></div>' +
          '<div class="field"><label for="provider-timeout">Request timeout (milliseconds)</label><input id="provider-timeout" name="providerTimeoutMs" type="number" min="10000" max="300000" step="1000" value="' + settings.providerTimeoutMs + '"></div>' +
          '<div class="settings-footer"><button type="button" data-action="reset-settings">Restore recommended defaults</button><div class="connection-actions"><button type="button" data-action="native-settings">Open native VS Code settings</button><button class="primary" type="submit">Save changes</button></div></div>' +
        '</form></details>' +
      '</section>';
    };
    const changeSummary = (s) => {
      if (!s.analysis) return '';
      const title = s.changeBrief ? sentence(s.changeBrief.whatChanged.summary, 'Unstaged Change Set') : s.thesis ? sentence(s.thesis.behavior.summary, 'Unstaged Change Set') : 'Unstaged Change Set';
      const count = s.analysis.changedFiles.length;
      const fileScope = s.selectedPathCount === null ? count + ' unstaged file' + (count === 1 ? '' : 's') : count + ' selected file' + (count === 1 ? '' : 's');
      const ignored = s.ignoredStagedFileCount > 0 ? '<span class="staged-ignored">' + s.ignoredStagedFileCount + ' staged file' + (s.ignoredStagedFileCount === 1 ? '' : 's') + ' outside this review</span>' : '';
      return '<section class="summary"><p class="eyebrow">' + esc(s.analysis.identity.repositoryRoot) + ' · ' + esc(s.analysis.identity.branch) + '</p><h1>' + esc(title) + '</h1><div class="meta"><span class="risk">' + (count === 0 ? 'No changes to assess' : 'Risk: ' + esc(s.analysis.risk.level)) + '</span><span>' + fileScope + '</span>' + ignored + (s.questionTotal ? '<span>' + s.questionTotal + ' question' + (s.questionTotal === 1 ? '' : 's') + '</span>' : '') + '</div></section>';
    };
    const changeBrief = (s) => {
      const brief = s.changeBrief; if (!brief) return '';
      const areas = brief.importantAreas.length ? brief.importantAreas.join(' · ') : 'No special area identified';
      const unresolved = brief.unresolved.length ? '<div class="brief-item wide"><b>Unresolved</b><ul>' + brief.unresolved.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ul></div>' : '';
      return '<details class="brief"><summary class="brief-head"><span class="brief-title">Change Brief <span class="brief-origin">' + (brief.goal.origin === 'inferred' ? 'Inferred goal' : 'Provided goal') + '</span></span><span class="brief-toggle" aria-hidden="true"></span></summary><div class="brief-grid"><div class="brief-item"><b>Goal</b><p>' + esc(brief.goal.summary) + '</p></div><div class="brief-item"><b>What changed</b><p>' + esc(brief.whatChanged.summary) + '</p></div><div class="brief-item"><b>Important areas</b><p>' + esc(areas) + '</p></div><div class="brief-item"><b>Main risk</b><p>' + esc(brief.mainRisk.summary) + '</p></div><div class="brief-item wide"><b>Validation</b><p>' + esc(brief.validation.summary) + '</p></div>' + unresolved + '</div></details>';
    };
    const whyItMatters = (s) => {
      if (s.questionPurpose) return s.questionPurpose;
      if (!s.question) return 'This helps you prepare to explain the Change Set during review.';
      return ({
        intent:'Confirm that the implemented behavior matches what you meant to achieve.',
        runtime_behavior:'Be ready to explain the main behavior without tracing every implementation detail.',
        dependencies_side_effects:'Notice the existing system area that this change relies on or affects.',
        failure_risk:'Recognize the failure a reviewer is most likely to care about.',
        validation:'Know what evidence supports the change and what may still need testing.',
        rollback:'Know the safest way to reverse the changed behavior if necessary.'
      })[s.question.knowledgeArea] || 'This helps you prepare to explain the Change Set during review.';
    };
    const evidence = (question) => '<div class="evidence"><span class="evidence-title">Relevant evidence</span><div class="evidence-links">' + question.evidence.map((item) => '<button class="evidence-link" data-action="open-evidence" data-revision="' + (item.revision || 'after') + '" data-content-hash="' + esc(item.contentHash) + '" data-file="' + esc(item.file) + '" data-line-start="' + item.lineStart + '" data-line-end="' + item.lineEnd + '">' + esc((item.revision || 'after') + ' · ' + item.file + ':' + item.lineStart + '–' + item.lineEnd) + '</button>').join('') + '</div></div>';
    const responseForm = (s) => {
      const q = s.question; const saved = s.draft;
      if (q.type !== 'free_text') return '<div class="notice">This saved check uses an old question format. CruxCue is replacing it with open-ended questions.</div>';
      const answer = saved?.type === 'free_text' ? saved.answer : '';
      return '<form id="response-form" data-question-id="' + esc(q.id) + '"><label class="answer-title" for="answer">Your answer</label><p class="answer-help">Explain in your own words; open the evidence when you are unsure.</p><textarea id="answer" maxlength="20000" required>' + esc(answer) + '</textarea><div class="autosave">Your draft is saved automatically.</div></form>';
    };
    const feedback = (s) => !s.evaluation ? '' : '<div class="feedback ' + (s.evaluation.passed ? 'pass' : 'fail') + '"><h3>' + (s.evaluation.passed ? 'Passed' : 'Try once more') + '</h3><p>' + esc(s.evaluation.feedback) + '</p>' + (s.evaluation.hint ? '<p><b>Hint:</b> ' + esc(s.evaluation.hint) + '</p>' : '') + (s.requiresRestatement ? '<p>Restate the idea in your own words to complete this question.</p>' : '') + '</div>';
    const savedResponse = (s) => {
      const saved = s.draft; if (!saved) return '';
      const value = saved.type === 'free_text' ? saved.answer : saved.answerIds.join(' → ');
      return '<section class="answer"><span class="answer-title">Your saved answer</span><p>' + esc(value) + '</p></section>';
    };
    const answersReview = (s) => {
      const answers = s.completedAnswers || [];
      return '<details class="answers-review"><summary><span>Your answers</span><span class="answers-count">' + answers.length + ' passed</span></summary><div class="answers-list">' + answers.map((item) => '<article class="saved-answer"><p class="saved-question">' + esc(item.question) + '</p><p class="saved-answer-text">' + esc(item.answer) + '</p></article>').join('') + '</div></details>';
    };
    const explanation = (s) => !s.questionExplanation ? '' : '<div class="explanation"><h3>Evidence-based answer</h3><p>' + esc(s.questionExplanation) + '</p><p class="restate">Now explain the idea in your own words. Showing this answer does not pass the question automatically.</p></div>';
    const technical = (s) => {
      const ctx = s.context; const analysis = s.analysis;
      const redactions = ctx ? ctx.snippets.reduce((total, snippet) => total + snippet.redactions.reduce((count, item) => count + (item.count || 1), 0), 0) : 0;
      const ai = ctx ? '<div class="tech-card"><h3>AI context</h3><p>' + ctx.snippets.length + ' snippets · ' + Math.max(1, Math.ceil(ctx.approximateBytes / 1024)) + ' KB · Provider: ' + esc(ctx.provider) + '</p><p>Secret scan: ' + (redactions ? redactions + ' item(s) redacted' : 'Passed') + '</p><details id="payload-review"><summary>Inspect payload</summary>' + ctx.snippets.map((snippet) => '<details><summary>' + esc(snippet.file + ':' + snippet.lineStart + '–' + snippet.lineEnd) + '</summary><pre>' + esc(snippet.content) + '</pre></details>').join('') + '</details></div>' : '';
      const risk = analysis ? '<div class="tech-card"><h3>Analysis</h3><p>Risk: ' + esc(analysis.risk.level) + '</p><ul>' + analysis.risk.reasons.map((reason) => '<li>' + esc(reason) + '</li>').join('') + '</ul><details><summary>Changed files</summary><ul class="files">' + analysis.changedFiles.map((file) => '<li>' + esc(file) + '</li>').join('') + '</ul></details></div>' : '';
      const analyzer = analysis ? (() => { const map = analysis.changeMap; const edges = [...map.callers, ...map.callees].filter((edge, index, all) => all.findIndex((candidate) => candidate.caller === edge.caller && candidate.callee === edge.callee) === index); const list = (items, empty) => items.length ? '<ul>' + items.map((item) => '<li>' + esc(typeof item === 'string' ? item : JSON.stringify(item)) + '</li>').join('') + '</ul>' : '<p>' + esc(empty) + '</p>'; return '<div class="tech-card"><h3>Analyzer findings</h3><details><summary>Runtime graph · ' + edges.length + ' edge(s)</summary>' + (edges.length ? '<ul>' + edges.map((edge) => '<li>' + esc(edge.caller + ' → ' + edge.callee) + '</li>').join('') + '</ul>' : '<p>No resolved runtime edge.</p>') + '</details><details><summary>Operational footprint</summary>' + list(map.dependencies.map((item) => item.type + ' · ' + item.injection), 'No resolved dependency.') + list(map.sideEffects.map((item) => item.kind + ': ' + item.detail), 'No resolved side effect.') + '</details><details><summary>Control surfaces</summary>' + list([...map.transactions, ...map.cacheInteractions, ...map.configurationKeys], 'No transaction, cache, or configuration control resolved.') + '</details><details><summary>Recovery and uncertainty</summary>' + list(map.rollbackLocations, 'No rollback location resolved.') + list(map.unknowns, 'No analyzer uncertainty recorded.') + '</details></div>'; })() : '';
      const thesis = s.thesis ? '<div class="tech-card"><h3>Change Thesis</h3>' + ['problem','behavior','runtimeFlow','invariant','risk','validation','rollback'].map((key) => '<details><summary>' + esc(key.replace(/([A-Z])/g, ' $1')) + '</summary><p>' + esc(s.thesis[key].summary) + '</p></details>').join('') + '</div>' : '';
      const gate = '<div class="tech-card"><h3>Verification</h3><p>Commit gate: ' + esc(s.gateState || 'preparing') + '</p>' + (s.revision ? '<p>Change Set updated: ' + s.revision.preserved + ' question(s) kept · ' + s.revision.regenerated + ' regenerated.</p>' : '') + (analysis ? '<code class="hash">' + esc(analysis.identity.changeId) + '</code>' : '') + '</div>';
      const learning = s.learningProfile ? '<div class="tech-card"><h3>Local learning history</h3><p>' + s.learningProfile.totalAttempts + ' submitted answer(s) · repository local</p><details><summary>Show broader concepts</summary><ul>' + s.learningProfile.concepts.slice(0, 8).map((concept) => '<li>' + esc(concept.concept) + ' — ' + esc(concept.outcome.replaceAll('_', ' ')) + '</li>').join('') + '</ul></details></div>' : '';
      return '<details class="technical"><summary>Technical details</summary><div class="technical-body">' + ai + risk + analyzer + thesis + gate + learning + '</div></details>';
    };
    const setup = (s) => {
      if (!s.analysis) return '<div class="setup"><h2>Preparing your Change Set</h2><p>CruxCue is reading unstaged changes. Files under Staged Changes stay parked and are ignored.</p></div>';
      if (stagedOnly(s)) return '<div class="setup"><h2>Your change is staged</h2><p>This view reviews unstaged changes. In Source Control, use Unstage Changes on the file you want to review, then refresh. Unstaging keeps your edits.</p></div>';
      if (!s.context) return '<div class="setup"><h2>No supported question context yet</h2><p>' + esc(s.error || 'Refresh after making a supported source change.') + '</p></div>';
      const redactions = s.context.snippets.reduce((total, snippet) => total + snippet.redactions.reduce((count, item) => count + (item.count || 1), 0), 0);
      if (!s.hasApiKey) return '<div class="setup"><h2>Connect ' + esc(s.context.provider) + '</h2><p>' + (s.context.provider === 'codex' ? 'Install Codex and sign in with your existing account. CruxCue uses an ephemeral, read-only session.' : 'Your OpenRouter key stays in VS Code SecretStorage.') + '</p></div>' + technical(s);
      if (s.contextConsentRequired) return '<div class="setup"><h2>Review this repository’s first AI payload</h2><p>This decision is requested once for this repository and provider, then only again when privacy risk changes.</p><div class="facts"><div class="fact"><b>' + s.context.snippets.length + '</b><span>snippets</span></div><div class="fact"><b>' + Math.max(1, Math.ceil(s.context.approximateBytes / 1024)) + ' KB</b><span>payload</span></div><div class="fact"><b>' + redactions + '</b><span>redacted</span></div></div><button class="link" data-action="inspect-payload">Inspect payload</button></div>' + technical(s);
      if (s.error && !s.busy) return '<div class="setup"><h2>Question preparation failed</h2><p>Automatic attempts have stopped. Your repository permission is saved. Retry when you are ready.</p></div>' + technical(s);
      return '<div class="setup"><h2>Preparing questions…</h2><p>Analysis, secret scanning, and question generation happen in the background. You can close this page and return later.</p></div>' + technical(s);
    };
    const renderQuestion = (s) => {
      const total = blockingTotal(s); const passedView = s.evaluation?.passed === true;
      const completed = total > 0 && s.passedQuestions >= total;
      if (completed && s.completedAnswers?.length) {
        return '<section class="setup"><h2>Understanding Check passed</h2><p>All required explanations were accepted for this exact Change Set.</p>' + answersReview(s) + '</section>' + technical(s);
      }
      const clarity = !passedView && s.question.type === 'free_text' ? '<button class="link" data-action="rephrase-question" title="Same concept and evidence; only the wording changes"' + (s.rephraseCount >= 2 ? ' disabled' : '') + '>Rephrase question</button>' + (!s.questionExplanation ? '<button class="link" data-action="show-question-explanation" title="Reveal a concise answer grounded in the cited evidence">Show answer</button>' : '') + (s.originalQuestionWording ? '<button class="link" data-action="restore-question-wording">Use original wording</button>' : '') : '';
      return '<div class="question-head"><strong>Question ' + Math.max(1, s.requiredQuestionNumber || s.questionNumber) + ' of ' + total + '</strong><span>' + s.passedQuestions + ' passed</span></div><progress max="' + Math.max(1, total) + '" value="' + s.passedQuestions + '"></progress><p class="question">' + esc(s.question.question) + '</p><div class="matter"><b>Why this matters</b>' + esc(whyItMatters(s)) + '</div>' + evidence(s.question) + feedback(s) + explanation(s) + (passedView ? savedResponse(s) : '<section class="answer">' + responseForm(s) + '</section>') + '<div class="secondary-row">' + ((s.requiredQuestionNumber || s.questionNumber) > 1 ? '<button class="link" data-action="previous-question">Back</button>' : '<span></span>') + '<div class="question-tools">' + clarity + '<button class="link" data-action="report-question">Report question problem</button></div></div>' + technical(s);
    };
    const renderAction = (s) => {
      let copy = '<b>Preparing questions…</b><span>You can stop safely and resume when you are ready.</span>'; let buttons = '<button data-action="stop-preparation">Stop preparation</button>';
      if (s.preparationPaused) { copy = '<b>Question preparation stopped</b><span>Your Change Set is preserved.</span>'; buttons = '<button class="primary" data-action="resume-preparation">Resume preparation</button>'; }
      else if (s.busy) { copy = '<b>' + esc(s.preparationDetail || s.busy) + '…</b><span>' + (s.busy === 'Preparing questions' ? 'You can stop safely and resume when you are ready.' : 'CruxCue will update this view when the operation finishes.') + '</span>'; buttons = s.busy === 'Preparing questions' ? '<button data-action="stop-preparation">Stop preparation</button>' : '<button class="primary" disabled>' + esc(s.busy) + '…</button>'; }
      else if (emptyChangeSet(s)) { copy = '<b>' + emptyLabel(s) + '</b><span>' + (stagedOnly(s) ? 'Unstage the file you want to review, then refresh.' : 'Make or select a change, then refresh.') + '</span>'; buttons = '<button class="primary" data-action="refresh">Refresh changes</button>'; }
      else if (s.receipt || s.gateState === 'not_required') { copy = '<b>Understanding Check passed</b><span>The exact Change Set will be validated once more.</span>'; buttons = '<button class="primary" data-action="commit-reviewed">Commit verified Change Set</button>'; }
      else if (s.question) {
        if (s.evaluation?.passed) { copy = '<b>Reviewing a passed question</b><span>Your saved progress is unchanged.</span>'; buttons = '<button class="primary" data-action="continue-question">Continue</button>'; }
        else { const remaining = Math.max(0, blockingTotal(s) - s.passedQuestions); copy = '<b>' + remaining + ' question' + (remaining === 1 ? '' : 's') + ' remaining</b><span>Answers and progress are saved automatically.</span>'; buttons = '<button class="primary" type="submit" form="response-form" id="primary-submit" disabled>Submit and continue</button>'; }
      } else if (!s.context) { copy = '<b>No supported context yet</b><span>Refresh the current Change Set.</span>'; buttons = '<button class="primary" data-action="refresh">Refresh changes</button>'; }
      else if (!s.hasApiKey) { copy = '<b>AI provider setup required</b><span>Configure ' + esc(s.context?.provider || 'the selected provider') + ' to continue.</span>'; buttons = '<button class="primary" data-action="configure-provider">Configure AI provider</button>'; }
      else if (s.contextConsentRequired && s.context) { copy = '<b>One privacy decision needed</b><span>Future normal checks run automatically.</span>'; buttons = '<button class="primary" data-action="approve-payload">Allow once and prepare questions</button>'; }

      if (s.error && !s.busy && s.context && s.hasApiKey && !s.contextConsentRequired && !s.question && !s.receipt && s.gateState !== 'not_required') { copy = '<b>Question preparation failed</b><span>Automatic attempts have stopped. Your permission is saved.</span>'; buttons = '<button class="primary" data-action="retry-questions">Retry questions</button>'; }
      return '<div class="actionbar"><div class="actionbar-inner"><div class="action-copy">' + copy + '</div><div class="actions">' + buttons + '</div></div></div>';
    };
    const render = () => {
      if (!state) return;
      if (activeView === 'settings') {
        status.innerHTML = '<span class="dot ' + ((state.settings.provider === 'codex' ? state.settings.codexConnected : state.settings.openrouterConnected) ? 'good' : '') + '"></span><span>AI settings</span>';
        app.innerHTML = renderSettings(state);
        actionbar.innerHTML = '';
        return;
      }
      setStatus(state);
      const notices = (state.busy ? '<div class="notice"><span class="spinner">↻</span> ' + esc(state.preparationDetail || state.busy) + '…</div>' : '') + (state.notice ? '<div class="notice">' + esc(state.notice) + '</div>' : '') + (state.error && state.context ? '<div class="error" role="alert">' + esc(state.error) + '</div>' : '');
      app.innerHTML = changeSummary(state) + changeBrief(state) + notices + (state.question ? renderQuestion(state) : setup(state));
      actionbar.innerHTML = renderAction(state);
      updateSubmit();
      if (state.busy) {
        app.querySelectorAll('button').forEach((button) => { button.disabled = true; });
        actionbar.querySelectorAll('button:not([data-action="stop-preparation"])').forEach((button) => { button.disabled = true; });
      }
    };
    const updateSubmit = () => {
      const form = document.getElementById('response-form'); const button = document.getElementById('primary-submit'); if (!form || !button) return;
      button.disabled = !document.getElementById('answer')?.value.trim();
    };
    const saveDraft = () => {
      const form = document.getElementById('response-form'); if (!form) return;
      vscode.postMessage({type:'saveDraft', questionId:form.dataset.questionId, draftType:'free_text', answer:document.getElementById('answer')?.value || ''});
    };
    const scheduleDraft = () => { clearTimeout(draftTimer); draftTimer = setTimeout(saveDraft, 650); };
    window.addEventListener('message', (event) => {
      if (event.data?.type === 'state') { state = event.data.state; render(); }
      if (event.data?.type === 'openSettings') { activeView = 'settings'; render(); }
    });
    document.addEventListener('input', (event) => { if (event.target.closest('#response-form')) { updateSubmit(); scheduleDraft(); } });
    document.addEventListener('change', (event) => { if (event.target.closest('#response-form')) { updateSubmit(); scheduleDraft(); } });
    document.addEventListener('submit', (event) => {
      if (event.target?.id === 'ai-settings-form') {
        event.preventDefault();
        const form = event.target;
        vscode.postMessage({
          type:'saveAiSettings',
          openrouterModel:form.elements.openrouterModel.value,
          codexModel:form.elements.codexModel.value,
          codexExecutablePath:form.elements.codexExecutablePath.value,
          providerTimeoutMs:Number(form.elements.providerTimeoutMs.value),
          automaticFallback:form.elements.automaticFallback.checked,
          openrouterFallbackModels:form.elements.fallbackModels.value.split(/\\r?\\n/).map((value) => value.trim()).filter(Boolean),
        });
        return;
      }
      if (event.target?.id !== 'response-form') return; event.preventDefault();
      vscode.postMessage({type:'submitAnswer', answer:document.getElementById('answer').value});
    });
    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action]'); const action = target?.dataset.action; if (!action) return;
      if (action === 'open-settings') { activeView = 'settings'; if (!state) vscode.postMessage({type:'ready'}); render(); return; }
      if (action === 'close-settings') { activeView = 'workflow'; render(); return; }
      if (action === 'select-provider') vscode.postMessage({type:'selectAiProvider', provider:target.dataset.provider});
      if (action === 'remove-key') vscode.postMessage({type:'removeApiKey'});
      if (action === 'codex-login') vscode.postMessage({type:'openCodexLogin'});
      if (action === 'test-connections') vscode.postMessage({type:'testAiConnections'});
      if (action === 'reset-settings') vscode.postMessage({type:'resetAiSettings'});
      if (action === 'native-settings') vscode.postMessage({type:'openNativeAiSettings'});
      if (action === 'refresh') vscode.postMessage({type:'refresh'});
      if (action === 'stop-preparation') vscode.postMessage({type:'stopPreparation'});
      if (action === 'resume-preparation') vscode.postMessage({type:'resumePreparation'});
      if (action === 'set-key') vscode.postMessage({type:'setApiKey'});
      if (action === 'configure-provider') vscode.postMessage({type:'configureAiProvider'});
      if (action === 'retry-questions') vscode.postMessage({type:'generateQuestion', consent:false});
      if (action === 'approve-payload') vscode.postMessage({type:'generateQuestion', consent:true});
      if (action === 'commit-reviewed') vscode.postMessage({type:'commitReviewedChanges'});
      if (action === 'continue-question') vscode.postMessage({type:'continueQuestion'});
      if (action === 'previous-question') vscode.postMessage({type:'showPreviousQuestion'});
      if (action === 'report-question') vscode.postMessage({type:'reportQuestion'});
      if (action === 'rephrase-question') vscode.postMessage({type:'rephraseQuestion', answer:document.getElementById('answer')?.value || ''});
      if (action === 'show-question-explanation') vscode.postMessage({type:'showQuestionExplanation', answer:document.getElementById('answer')?.value || ''});
      if (action === 'restore-question-wording') vscode.postMessage({type:'restoreQuestionWording'});
      if (action === 'inspect-payload') { const details = document.getElementById('payload-review'); if (details) { details.open = true; details.scrollIntoView({behavior:'smooth', block:'center'}); } }
      if (action === 'open-evidence') vscode.postMessage({type:'openEvidence', revision:target.dataset.revision, contentHash:target.dataset.contentHash, file:target.dataset.file, lineStart:Number(target.dataset.lineStart), lineEnd:Number(target.dataset.lineEnd)});
    });
    vscode.postMessage({type:'ready'});
  </script>
</body>
</html>`;
}
