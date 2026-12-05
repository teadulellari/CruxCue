import { expect, it, vi } from "vitest";

vi.mock("vscode", () => ({ window: { showErrorMessage: vi.fn() } }));
vi.mock("./repository-context", () => ({
  selectedRepository: () => "/fixture",
  repositoryConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
}));
vi.mock("./check-preparation", () => ({
  API_KEY_SECRET: "test", DEFAULT_OPENROUTER_MODEL: "test", DEFAULT_OPENROUTER_FALLBACK_MODELS: [],
  configuredAiProvider: () => ({ provider: "codex", model: "test", fallbackModels: [] }),
  configuredProviderTimeoutMs: () => 1000, configuredCodexExecutablePath: () => "codex",
  configuredProviderAccess: async () => ({ available: true }), createConfiguredProvider: vi.fn(),
}));
import { WorkflowPanel } from "./workflow-panel";

it("keeps permission after generation fails and serializes retries through the background coordinator", async () => {
  const states: any[] = [];
  let receive!: (message: unknown) => Promise<void>;
  let consent = false;
  const identity = { repositoryRoot: "/fixture", changeId: "same" };
  const captured = { changeId: "same", provider: "codex", model: "test", snippets: [], risk: { level: "medium" } };
  const saveConsent = vi.fn(async () => { consent = true; });
  const api = {
    ActiveCheckNotFoundError: class extends Error {},
    analyzeStagedChanges: async () => ({ identity, risk: { level: "medium" }, changedFiles: ["file.ts"], changeMap: { callers: [] } }),
    loadRepositoryPolicy: async () => ({ enforcement: {} }),
    buildQuestionContextPackage: async () => captured,
    checkRemoteProviderConsent: async () => ({ valid: consent }), saveRemoteProviderConsent: saveConsent,
    buildLearningProfile: async () => null,
    inspectWorkingTreeChangeScope: async () => ({ unstagedPaths: ["file.ts"], stagedPaths: [] }),
    requiredBlockingQuestionsForRisk: () => 2, suggestChangeSetGroups: () => [],
    loadActiveCheck: async () => { throw new Error("No saved check"); },
    checkReceiptStatusForAnalysis: async () => ({ state: "missing" }),
  };
  const surface = {
    visible: true, onDidDispose: () => ({ dispose() {} }),
    webview: { html: "", onDidReceiveMessage: (handler: typeof receive) => { receive = handler; return { dispose() {} }; }, postMessage: (message: any) => { states.push(structuredClone(message.state)); return Promise.resolve(true); } },
  };
  let panel: any;
  const stop = vi.fn(async () => panel.backgroundPreparationPaused());
  const resume = vi.fn(async () => {
    // Permission must already be reflected before any provider result arrives.
    expect(states.at(-1).contextConsentRequired).toBe(false);
    panel.backgroundPreparationStarted();
    panel.backgroundPreparationFailed("Evidence index 160 is outside the captured context.");
  });
  panel = new (WorkflowPanel as any)(surface, {}, () => {}, stop, resume);
  panel.api = async () => api;
  panel.refreshSelectedRegions = async () => {};
  panel.withCandidateIndex = async (_api: unknown, operation: any) => operation({ repositoryRoot: "/fixture", environment: {} });
  panel.providerReady = async () => true;
  panel.loadAiSettingsState = async () => ({});
  panel.captureCandidateIdentityAndPolicy = async () => ({ identity, repositoryPolicy: {} });
  await panel.refreshAnalysis();
  expect(states.at(-1).error).toBeNull();
  expect(states.at(-1).contextConsentRequired).toBe(true);
  await Promise.all([receive({ type: "generateQuestion", consent: true }), receive({ type: "generateQuestion", consent: true })]);
  expect(states.at(-1).error).toContain("160");
  expect(saveConsent).toHaveBeenCalledTimes(1);
  expect(resume).toHaveBeenCalledTimes(1);
  expect(states.at(-1)).toMatchObject({ contextConsentRequired: false, busy: null, error: expect.stringContaining("160") });
  await receive({ type: "generateQuestion", consent: false });
  expect(states.at(-1).error).toContain("160");
  expect(saveConsent).toHaveBeenCalledTimes(1);
  expect(resume).toHaveBeenCalledTimes(2);
  // A newly invalid privacy decision is still required; retry is not consent.
  consent = false;
  await receive({ type: "generateQuestion", consent: false });
  expect(states.at(-1).contextConsentRequired).toBe(true);
  expect(resume).toHaveBeenCalledTimes(2);
  expect(saveConsent).toHaveBeenCalledTimes(1);
  // Approval in another window is honored even when this panel was stale.
  consent = true;
  await receive({ type: "generateQuestion", consent: false });
  expect(resume).toHaveBeenCalledTimes(3);
  expect(saveConsent).toHaveBeenCalledTimes(1);
  // Background Git notifications cannot reset the busy state during generation.
  panel.backgroundPreparationStarted();
  const refresh = vi.spyOn(panel, "refreshAnalysis");
  await panel.repositoryChanged();
  expect(refresh).not.toHaveBeenCalled();
  panel.dispose();
});
