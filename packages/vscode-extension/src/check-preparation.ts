import { repositoryConfiguration } from "./repository-context";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import * as vscode from "vscode";

import type {
  ActiveCheckSession,
  QuestionContextPackage,
  UnderstandingQuestion,
  VerificationReceipt,
  WorkingTreeCandidateIndex,
  WorkingTreeChangeRegion,
} from "@cruxcue/core/workflow";
import { PRODUCT_INFO } from "@cruxcue/core/product";

export const API_KEY_SECRET = "cruxcue.openrouterApiKey";
export const DEFAULT_OPENROUTER_MODEL = "openai/gpt-5.6-terra";
export const DEFAULT_OPENROUTER_FALLBACK_MODELS = [
  "openai/gpt-5.6-luna",
  "openrouter/free",
] as const;
const OPENROUTER_ROUTE_PREFIX = "cruxcue-route:";

type WorkflowApi = typeof import("@cruxcue/core/workflow");

export interface ChangeSetSelection {
  readonly paths?: readonly string[];
  readonly regions?: readonly WorkingTreeChangeRegion[];
}

export type CheckPreparationResult =
  | {
      readonly state: "questions_ready";
      readonly total: number;
      readonly passed: number;
      readonly preserved: number;
      readonly regenerated: number;
      readonly changeId: string;
    }
  | {
      readonly state: "ready_to_commit";
      readonly total: number;
      readonly passed: number;
      readonly receipt?: VerificationReceipt;
      readonly changeId: string;
    }
  | {
      readonly state: "consent_required";
      readonly changeId: string;
    }
  | {
      readonly state: "provider_setup_required";
      readonly provider: "openrouter" | "codex";
      readonly detail: string;
      readonly changeId: string;
    }
  | {
      readonly state: "unsupported";
      readonly detail: string;
      readonly changeId?: string;
    };

let workflowApi: Promise<WorkflowApi> | undefined;
let configuredExtensionPath: string | undefined;

export async function loadWorkflowApi(
  context: vscode.ExtensionContext,
): Promise<WorkflowApi> {
  workflowApi ??= import("@cruxcue/core/workflow");
  const api = await workflowApi;
  if (configuredExtensionPath !== context.extensionPath) {
    api.configureJavaParserWasmPaths({
      runtime: join(
        context.extensionPath,
        "dist",
        "assets",
        "web-tree-sitter.wasm",
      ),
      java: join(
        context.extensionPath,
        "dist",
        "assets",
        "tree-sitter-java.wasm",
      ),
    });
    configuredExtensionPath = context.extensionPath;
  }
  return api;
}

export interface ConfiguredAiProvider {
  readonly provider: "openrouter" | "codex";
  readonly model: string;
  readonly primaryModel: string;
  readonly fallbackModels: readonly string[];
}

function normalizedFallbackModels(candidate: readonly string[]): string[] {
  return [...new Set(candidate.map((model) => model.trim()).filter(Boolean))].slice(
    0,
    3,
  );
}

function openRouterRouteIdentity(models: readonly string[]): string {
  return `${OPENROUTER_ROUTE_PREFIX}${models.join(",")}`;
}

function decodeOpenRouterRoute(model: string): readonly string[] {
  if (!model.startsWith(OPENROUTER_ROUTE_PREFIX)) return [model];
  const decoded = normalizedFallbackModels(
    model.slice(OPENROUTER_ROUTE_PREFIX.length).split(","),
  );
  return decoded.length > 0 ? decoded : [DEFAULT_OPENROUTER_MODEL];
}

export function configuredAiProvider(): ConfiguredAiProvider {
  const configuration = repositoryConfiguration();
  const provider = configuration.get<"openrouter" | "codex">(
    "aiProvider",
    "openrouter",
  );
  if (provider === "codex") {
    const model = configuration.get<string>("codexModel", "default").trim() || "default";
    return { provider, model, primaryModel: model, fallbackModels: [] };
  }
  const primaryModel =
    configuration.get<string>("openrouterModel", DEFAULT_OPENROUTER_MODEL).trim() ||
    DEFAULT_OPENROUTER_MODEL;
  const fallbackModels = configuration.get<boolean>("automaticFallback", true)
    ? normalizedFallbackModels(
        configuration.get<readonly string[]>(
          "openrouterFallbackModels",
          DEFAULT_OPENROUTER_FALLBACK_MODELS,
        ),
      ).filter((model) => model !== primaryModel)
    : [];
  return {
    provider,
    primaryModel,
    fallbackModels,
    model:
      fallbackModels.length > 0
        ? openRouterRouteIdentity([primaryModel, ...fallbackModels])
        : primaryModel,
  };
}

export function configuredProviderTimeoutMs(): number {
  const configuration = repositoryConfiguration();
  return configuration.get<number>(
    "providerTimeoutMs",
    configuration.get<number>("openrouterTimeoutMs", 60_000),
  );
}

export function configuredCodexExecutablePath(): string {
  return (
    repositoryConfiguration()
      .get<string>("codexExecutablePath", "codex")
      .trim() || "codex"
  );
}

export async function storedApiKey(
  context: vscode.ExtensionContext,
): Promise<string | undefined> {
  const stored = await context.secrets.get(API_KEY_SECRET);
  return stored?.trim() || process.env.OPENROUTER_API_KEY?.trim() || undefined;
}

export async function configuredProviderAccess(
  api: WorkflowApi,
  context: vscode.ExtensionContext,
): Promise<{ readonly available: boolean; readonly detail: string }> {
  const configured = configuredAiProvider();
  if (configured.provider === "openrouter") {
    return (await storedApiKey(context)) === undefined
      ? {
          available: false,
          detail: "Set an OpenRouter API key in VS Code SecretStorage.",
        }
      : { available: true, detail: "OpenRouter API key is available." };
  }
  return await api.checkCodexAvailability({
    executablePath: configuredCodexExecutablePath(),
  });
}

export async function createConfiguredProvider(
  api: WorkflowApi,
  context: vscode.ExtensionContext,
  model: string,
  signal?: AbortSignal,
) {
  const configured = configuredAiProvider();
  if (configured.provider === "codex") {
    return api.createAiProvider({
      provider: "codex",
      model,
      executablePath: configuredCodexExecutablePath(),
      timeoutMs: configuredProviderTimeoutMs(),
      ...(signal === undefined ? {} : { signal }),
    });
  }
  const apiKey = await storedApiKey(context);
  if (apiKey === undefined) {
    throw new Error("Set an OpenRouter API key before contacting OpenRouter.");
  }
  const route = decodeOpenRouterRoute(model);
  const primaryModel = route[0] ?? DEFAULT_OPENROUTER_MODEL;
  return api.createAiProvider({
    provider: "openrouter",
    apiKey,
    model: primaryModel,
    modelIdentity: model,
    fallbackModels: route.slice(1),
    timeoutMs: configuredProviderTimeoutMs(),
    ...(signal === undefined ? {} : { signal }),
  });
}

export async function withChangeSetCandidate<T>(
  api: WorkflowApi,
  workingDirectory: string,
  selection: ChangeSetSelection,
  operation: (candidate: WorkingTreeCandidateIndex) => Promise<T>,
): Promise<T> {
  if (selection.regions !== undefined) {
    return await api.withSelectedWorkingTreeRegionCandidateIndex(
      workingDirectory,
      selection.regions,
      operation,
    );
  }
  if (selection.paths !== undefined) {
    return await api.withSelectedWorkingTreeCandidateIndex(
      workingDirectory,
      selection.paths,
      operation,
    );
  }
  return await api.withWorkingTreeCandidateIndex(workingDirectory, operation);
}

function blockingProgress(session: ActiveCheckSession): {
  readonly total: number;
  readonly passed: number;
} {
  const questions = session.questions ?? [session.question];
  const blocking = new Set(
    questions.filter((question) => question.blocking).map((question) => question.id),
  );
  const passed = new Set(
    (session.questionEvaluations ?? [])
      .filter(
        (evaluation) =>
          evaluation.result.passed && blocking.has(evaluation.questionId),
      )
      .map((evaluation) => evaluation.questionId),
  );
  return { total: blocking.size, passed: passed.size };
}

function containsOnlyOpenEndedQuestions(session: ActiveCheckSession): boolean {
  return (session.questions ?? [session.question]).every(
    (question) => question.type === "free_text",
  );
}

function relevantSnippetKinds(
  question: UnderstandingQuestion,
): ReadonlySet<QuestionContextPackage["snippets"][number]["kind"]> {
  if (question.knowledgeArea === "validation") {
    return new Set(["changed_symbol", "changed_region", "relevant_test"]);
  }
  if (
    ["runtime_behavior", "failure_risk", "dependencies_side_effects"].includes(
      question.knowledgeArea,
    )
  ) {
    return new Set(["changed_symbol", "changed_region", "caller", "related_source"]);
  }
  return new Set(["changed_symbol", "changed_region"]);
}

function contextFingerprint(
  context: QuestionContextPackage,
  kinds: ReadonlySet<QuestionContextPackage["snippets"][number]["kind"]>,
): string {
  return JSON.stringify(context.workContext ?? null) + "\n" + context.snippets
    .filter((snippet) => kinds.has(snippet.kind))
    .map(
      (snippet) =>
        `${snippet.revision ?? "after"}\0${snippet.kind}\0${snippet.file}\0${snippet.lineStart}\0${snippet.lineEnd}\0${snippet.contentHash}`,
    )
    .sort()
    .join("\n");
}

function questionStillGrounded(
  question: UnderstandingQuestion,
  previousContext: QuestionContextPackage,
  nextContext: QuestionContextPackage,
): boolean {
  const kinds = relevantSnippetKinds(question);
  if (
    contextFingerprint(previousContext, kinds) !==
    contextFingerprint(nextContext, kinds)
  ) {
    return false;
  }
  return question.evidence.every((evidence) =>
    nextContext.snippets.some(
      (snippet) =>
        snippet.file === evidence.file &&
        snippet.contentHash === evidence.contentHash &&
        (snippet.revision ?? "after") === (evidence.revision ?? "after") &&
        snippet.symbol === evidence.symbol &&
        evidence.lineStart >= snippet.lineStart &&
        evidence.lineEnd <= snippet.lineEnd,
    ),
  );
}

function mergeReusableQuestions(
  previous: ActiveCheckSession | undefined,
  nextContext: QuestionContextPackage,
  generated: readonly UnderstandingQuestion[],
  currentStyleVersion: number,
): {
  readonly questions: readonly UnderstandingQuestion[];
  readonly preservedQuestionIds: readonly string[];
  readonly regeneratedQuestionIds: readonly string[];
} {
  if (
    previous === undefined ||
    previous.questionStyleVersion !== currentStyleVersion ||
    previous.context.provider !== nextContext.provider ||
    previous.context.model !== nextContext.model ||
    previous.context.risk.level !== nextContext.risk.level
  ) {
    return {
      questions: generated,
      preservedQuestionIds: [],
      regeneratedQuestionIds: generated.map((question) => question.id),
    };
  }
  const previousQuestions = previous.questions ?? [previous.question];
  const used = new Set<string>();
  const questions = generated.map((fresh) => {
    const reusable = previousQuestions.find(
      (candidate) =>
        candidate.type === "free_text" &&
        fresh.type === "free_text" &&
        !used.has(candidate.id) &&
        candidate.blocking === fresh.blocking &&
        candidate.critical === fresh.critical &&
        candidate.knowledgeArea === fresh.knowledgeArea &&
        candidate.reviewConceptId === fresh.reviewConceptId &&
        candidate.question === fresh.question &&
        JSON.stringify(candidate.requiredConcepts) === JSON.stringify(fresh.requiredConcepts) &&
        JSON.stringify(candidate.evidence) === JSON.stringify(fresh.evidence) &&
        questionStillGrounded(candidate, previous.context, nextContext),
    );
    if (reusable === undefined) return fresh;
    used.add(reusable.id);
    return reusable;
  });
  return {
    questions,
    preservedQuestionIds: [...used],
    regeneratedQuestionIds: questions
      .filter((question) => !used.has(question.id))
      .map((question) => question.id),
  };
}

async function loadPreviousSession(
  api: WorkflowApi,
  workingDirectory: string,
): Promise<ActiveCheckSession | undefined> {
  try {
    return await api.loadActiveCheck(workingDirectory);
  } catch (error) {
    if (error instanceof api.ActiveCheckNotFoundError) return undefined;
    throw error;
  }
}

export async function inspectPreparedCheck(
  context: vscode.ExtensionContext,
  workingDirectory: string,
  selection: ChangeSetSelection,
): Promise<CheckPreparationResult | undefined> {
  const api = await loadWorkflowApi(context);
  return await withChangeSetCandidate(
    api,
    workingDirectory,
    selection,
    async ({ repositoryRoot, environment }) => {
      const [identity, policy, analysis] = await Promise.all([
        api.captureChangeIdentity(repositoryRoot, { environment }),
        api.loadRepositoryPolicy(repositoryRoot, { environment }),
        api.analyzeStagedChanges(repositoryRoot, { environment }),
      ]);
      const gate = await api.checkReceiptStatusForAnalysis(analysis, policy);
      if (gate.state === "valid" || gate.state === "not_required") {
        return {
          state: "ready_to_commit",
          total: gate.state === "valid" ? gate.receipt.blockingQuestions : 0,
          passed: gate.state === "valid" ? gate.receipt.passedQuestions : 0,
          ...(gate.state === "valid" ? { receipt: gate.receipt } : {}),
          changeId: identity.changeId,
        };
      }
      const existing = await loadPreviousSession(api, workingDirectory);
      if (existing === undefined) return undefined;
      if (!containsOnlyOpenEndedQuestions(existing)) return undefined;
      if (
        existing.questionStyleVersion !== api.CURRENT_QUESTION_STYLE_VERSION ||
        existing.context.provider !== configuredAiProvider().provider ||
        existing.context.model !== configuredAiProvider().model ||
        JSON.stringify(existing.context.workContext) !== JSON.stringify(api.workContextFromGoal(repositoryConfiguration(workingDirectory).get<string>("reviewGoal", "")))
      ) {
        return undefined;
      }
      try {
        api.assertActiveCheckMatchesChange(existing, identity);
      } catch {
        return undefined;
      }
      const progress = blockingProgress(existing);
      return {
        state: "questions_ready",
        ...progress,
        preserved: existing.revision?.preservedQuestionIds.length ?? 0,
        regenerated: existing.revision?.regeneratedQuestionIds.length ?? 0,
        changeId: identity.changeId,
      };
    },
  );
}

export class PreparationSupersededError extends Error {}

export interface PreparationCallbacks {
  readonly progress?: (stage: string, elapsedMs: number) => void;
  readonly diagnostics?: (value: unknown) => void;
}

export async function prepareCheckInBackground(
  context: vscode.ExtensionContext,
  workingDirectory: string,
  selection: ChangeSetSelection,
  signal?: AbortSignal,
  callbacks: PreparationCallbacks = {},
): Promise<CheckPreparationResult> {
  const api = await loadWorkflowApi(context);
  const started = performance.now();
  const timeoutMs = repositoryConfiguration(workingDirectory).get<number>("preparationTimeoutMs", 90_000);
  let stage = "Reading changes";
  const progress = (next: string) => { stage = next; callbacks.progress?.(stage, Math.round(performance.now() - started)); };
  const heartbeat = setInterval(() => progress(stage), 1_000);
  progress(stage);
  try {
    const result = await api.withPreparationBudget(signal, timeoutMs, async runSignal =>
      prepareCheck(context, workingDirectory, selection, runSignal, { ...callbacks, progress: next => progress(next) }));
    callbacks.diagnostics?.({ outcome: result.state, totalMs: Math.round(performance.now() - started) });
    return result;
  } catch (error) {
    callbacks.diagnostics?.({ outcome: "stopped", stage, totalMs: Math.round(performance.now() - started), reason: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally { clearInterval(heartbeat); }
}

async function prepareCheck(
  context: vscode.ExtensionContext,
  workingDirectory: string,
  selection: ChangeSetSelection,
  signal: AbortSignal,
  callbacks: PreparationCallbacks,
): Promise<CheckPreparationResult> {
  const api = await loadWorkflowApi(context);
  const existing = await loadPreviousSession(api, workingDirectory);
  const prepared = await withChangeSetCandidate(
    api,
    workingDirectory,
    selection,
    async ({ repositoryRoot, environment }) => {
      const [analysis, policy] = await Promise.all([
        api.analyzeStagedChanges(repositoryRoot, { environment }),
        api.loadRepositoryPolicy(repositoryRoot, { environment }),
      ]);
      const target = api.requiredBlockingQuestionsForRisk(
        policy.enforcement,
        analysis.risk.level,
      );
      const gate = await api.checkReceiptStatusForAnalysis(analysis, policy);
      if (gate.state === "valid" || gate.state === "not_required") {
        return { analysis, policy, target, gate, contextPackage: undefined };
      }
      if (existing && existing.identity.changeId === analysis.identity.changeId &&
          containsOnlyOpenEndedQuestions(existing) && existing.questionStyleVersion === api.CURRENT_QUESTION_STYLE_VERSION &&
          existing.context.provider === configuredAiProvider().provider && existing.context.model === configuredAiProvider().model &&
          JSON.stringify(existing.context.workContext) === JSON.stringify(api.workContextFromGoal(repositoryConfiguration(workingDirectory).get<string>("reviewGoal", "")))) {
        // Local identity/policy analysis still runs; expensive context gathering doesn't.
        return { analysis, policy, target, gate, contextPackage: existing.context };
      }
      let contextPackage: QuestionContextPackage;
      try {
        const configured = configuredAiProvider();
        contextPackage = await api.buildQuestionContextPackage(analysis, {
          provider: configured.provider,
          model: configured.model,
          gitEnvironment: environment,
                goal: repositoryConfiguration(workingDirectory).get<string>("reviewGoal", ""),
        });
      } catch (error) {
        return {
          analysis,
          policy,
          target,
          gate,
          contextPackage: undefined,
          contextError: error instanceof Error ? error.message : String(error),
        };
      }
      return { analysis, policy, target, gate, contextPackage };
    },
  );
  const changeId = prepared.analysis.identity.changeId;
  if (prepared.gate.state === "valid" || prepared.gate.state === "not_required") {
    return {
      state: "ready_to_commit",
      total:
        prepared.gate.state === "valid"
          ? prepared.gate.receipt.blockingQuestions
          : 0,
      passed:
        prepared.gate.state === "valid"
          ? prepared.gate.receipt.passedQuestions
          : 0,
      ...(prepared.gate.state === "valid"
        ? { receipt: prepared.gate.receipt }
        : {}),
      changeId,
    };
  }
  if (prepared.contextPackage === undefined) {
    return {
      state: "unsupported",
      detail: prepared.contextError ?? "No supported question context is available.",
      changeId,
    };
  }

  signal.throwIfAborted();
  if (existing !== undefined) {
    try {
      api.assertActiveCheckMatchesChange(existing, prepared.analysis.identity);
      if (
        containsOnlyOpenEndedQuestions(existing) &&
        existing.questionStyleVersion === api.CURRENT_QUESTION_STYLE_VERSION &&
        existing.context.provider === configuredAiProvider().provider &&
        existing.context.model === configuredAiProvider().model &&
        JSON.stringify(existing.context.workContext) === JSON.stringify(api.workContextFromGoal(repositoryConfiguration(workingDirectory).get<string>("reviewGoal", "")))
      ) {
        const progress = blockingProgress(existing);
        return {
          state: "questions_ready",
          ...progress,
          preserved: existing.revision?.preservedQuestionIds.length ?? 0,
          regenerated: existing.revision?.regeneratedQuestionIds.length ?? 0,
          changeId,
        };
      }
    } catch {
      // A stale session can still contribute safely reusable questions below.
    }
  }

  const providerAccess = await configuredProviderAccess(api, context);
  if (!providerAccess.available) {
    return {
      state: "provider_setup_required",
      provider: configuredAiProvider().provider,
      detail: providerAccess.detail,
      changeId,
    };
  }
  const consent = await api.checkRemoteProviderConsent(
    prepared.analysis.identity.repositoryRoot,
    prepared.contextPackage.provider,
    prepared.policy,
    prepared.contextPackage,
  );
  if (!consent.valid) return { state: "consent_required", changeId };
  if (signal?.aborted) throw new Error("Background preparation was cancelled.");

  const labels = { analysis: "Finding important changes", drafting: "Preparing questions", quality: "Checking question quality", cache: "Loading prepared questions" };
  const review = await api.prepareUnderstandingReview(prepared.contextPackage, {
    workingDirectory, policy: prepared.policy, requiredQuestions: prepared.target, signal,
    createProvider: () => createConfiguredProvider(api, context, prepared.contextPackage!.model, signal),
    onProgress: progress => callbacks.progress?.(labels[progress.stage], progress.elapsedMs),
  });
  callbacks.diagnostics?.({ cacheHit: review.cacheHit, reusedDrafts: review.reusedDrafts, stages: review.timings, aiPreparationMs: review.durationMs });
  const { thesis, reviewPlan, questions: generated } = review;
  const changeBrief = api.buildChangeBrief(prepared.contextPackage, thesis);
  const merged = mergeReusableQuestions(
    existing,
    prepared.contextPackage,
    generated,
    api.CURRENT_QUESTION_STYLE_VERSION,
  );
  const preserved = new Set(merged.preservedQuestionIds);
  const previousEvaluations =
    existing?.questionEvaluations?.filter((evaluation) =>
      preserved.has(evaluation.questionId),
    ) ?? [];
  const passed = new Set(
    previousEvaluations
      .filter((evaluation) => evaluation.result.passed)
      .map((evaluation) => evaluation.questionId),
  );
  const firstQuestion =
    merged.questions.find(
      (question) => question.blocking && !passed.has(question.id),
    ) ?? merged.questions[0];
  if (firstQuestion === undefined) {
    return {
      state: "unsupported",
      detail: "No Understanding Check was generated.",
      changeId,
    };
  }
  const identity = await withChangeSetCandidate(
    api,
    workingDirectory,
    selection,
    async ({ repositoryRoot, environment }) =>
      await api.captureChangeIdentity(repositoryRoot, { environment }),
  );
  if (identity.changeId !== changeId || signal?.aborted) {
    signal.throwIfAborted();
    throw new PreparationSupersededError("The Change Set changed while questions were being prepared.");
  }
  const session = api.ActiveCheckSessionSchema.parse({
    version: 1,
    identity,
    context: prepared.contextPackage,
    thesis,
    changeBrief,
    reviewPlan,
    question: firstQuestion,
    questions: merged.questions,
    questionStyleVersion: api.CURRENT_QUESTION_STYLE_VERSION,
    questionSetId: randomUUID(),
    createdAt: new Date().toISOString(),
    replacementCount: 0,
    questionEvaluations: previousEvaluations,
    attempts:
      existing?.attempts?.filter((attempt) =>
        preserved.has(attempt.result.questionId),
      ) ?? [],
    drafts:
      existing?.drafts?.filter((draft) => preserved.has(draft.questionId)) ?? [],
    ...(existing === undefined || existing.identity.changeId === identity.changeId
      ? {}
      : {
          revision: {
            previousChangeId: existing.identity.changeId,
            preservedQuestionIds: merged.preservedQuestionIds,
            regeneratedQuestionIds: merged.regeneratedQuestionIds,
            revisedAt: new Date().toISOString(),
          },
        }),
  });
  signal.throwIfAborted();
  callbacks.progress?.("Saving questions", 0);
  await api.saveActiveCheck(identity.repositoryRoot, session);
  await api
    .recordWorkflowStarted(identity.repositoryRoot, session, "vscode")
    .catch(() => undefined);
  const progress = blockingProgress(session);
  if (progress.total > 0 && progress.passed >= progress.total) {
    const key = await api.loadOrCreateSigningKey(identity.repositoryRoot);
    const receipt = api.issueVerificationReceipt(session, identity, key, {
      toolVersion: PRODUCT_INFO.version,
      policy: prepared.policy.enforcement,
    });
    await api.saveVerificationReceipt(identity.repositoryRoot, receipt);
    return {
      state: "ready_to_commit",
      ...progress,
      receipt,
      changeId,
    };
  }
  return {
    state: "questions_ready",
    ...progress,
    preserved: merged.preservedQuestionIds.length,
    regenerated: merged.regeneratedQuestionIds.length,
    changeId,
  };
}
