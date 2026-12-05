import { PreparationSchedule } from "./preparation-schedule";
import { PreparationFailures } from "./preparation-failures";
import { conflictingExtension } from "./installation-conflict";
import { repositoryConfiguration, chooseRepository, selectedRepository, setSelectedRepository, workspaceRepositories } from "./repository-context";
import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import * as vscode from "vscode";

import {
  analyzeStagedChanges,
  resolveRepositoryRoot,
  buildLearningProfile,
  buildWorkflowFrictionMetrics,
  checkReceiptStatusForAnalysis,
  createCommitBypassAuthorization,
  deleteLocalData,
  listBypassAuditEvents,
  listPolicySkipEvents,
  listQuestionReplacementEvents,
  listPushBypassAuditEvents,
  listUnderstandingEvidence,
  listVerificationReceipts,
  listWorkingTreeChangeRegions,
  loadOrCreateSigningKey,
  loadSigningKey,
  loadRepositoryPolicy,
  replaceCommitBypassAuthorization,
  verifyUnderstandingEvidenceSignature,
  withWorkingTreeCandidateIndex,
  withSelectedWorkingTreeCandidateIndex,
  withSelectedWorkingTreeRegionCandidateIndex,
  type WorkingTreeChangeRegion,
} from "@cruxcue/core";

import {
  checkWorkingTreeReceiptStatus,
  resolveGateWatchPaths,
  type ReceiptGateStatus,
} from "@cruxcue/core/gate-status";
import { PRODUCT_INFO } from "@cruxcue/core/product";

import { WorkflowPanel } from "./workflow-panel";
import {
  inspectPreparedCheck,
  prepareCheckInBackground,
  PreparationSupersededError,
  type CheckPreparationResult,
} from "./check-preparation";

type DisplayState =
  | { readonly kind: "checking" }
  | { readonly kind: "preparing" }
  | { readonly kind: "paused" }
  | { readonly kind: "prepared"; readonly result: CheckPreparationResult }
  | { readonly kind: "unavailable"; readonly detail: string }
  | { readonly kind: "gate"; readonly status: ReceiptGateStatus };

interface GitRepository {
  readonly state: { readonly onDidChange: vscode.Event<void> };
}

interface ScmResourceStateLike {
  readonly resourceUri?: vscode.Uri;
  readonly sourceUri?: vscode.Uri;
}

function selectedScmUris(values: readonly unknown[]): vscode.Uri[] {
  const uris: vscode.Uri[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== "object" || value === null) return;
    const resource = value as ScmResourceStateLike;
    const uri = resource.resourceUri ?? resource.sourceUri;
    if (uri instanceof vscode.Uri && uri.scheme === "file") uris.push(uri);
  };
  for (const value of values) visit(value);
  return uris.filter(
    (uri, index, all) =>
      all.findIndex((candidate) => candidate.fsPath === uri.fsPath) === index,
  );
}

interface GitApi {
  readonly repositories: readonly GitRepository[];
  readonly onDidOpenRepository: vscode.Event<GitRepository>;
}

interface GitExtensionExports {
  getAPI(version: 1): GitApi;
}

const REASON_LABELS: Readonly<Record<string, string>> = {
  evidence_coverage_outdated: "This receipt predates complete diff evidence. Prepare a new review.",
  missing_receipt: "No verification receipt has been issued.",
  missing_signing_key: "The repository signing key is missing.",
  invalid_signature: "The receipt signature is invalid.",
  repository_changed: "The receipt belongs to another repository.",
  branch_changed: "The branch changed after verification.",
  base_commit_changed: "The base commit changed after verification.",
  staged_tree_changed: "The reviewed unstaged Change Set changed after verification.",
  change_id_changed: "The canonical reviewed-change identity changed.",
  policy_changed: "The enforcement policy changed.",
  insufficient_questions: "The receipt has too few blocking questions.",
  blocking_question_failed: "A blocking question has not passed.",
  critical_question_failed: "A critical question has not passed.",
  receipt_not_yet_valid: "The receipt timestamp is in the future.",
  receipt_expired: "The receipt has expired under repository policy.",
};

function reasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? reason.replaceAll("_", " ");
}

function tooltip(lines: readonly string[]): vscode.MarkdownString {
  return new vscode.MarkdownString(lines.join("\n\n"));
}

function watchPattern(path: string): vscode.RelativePattern {
  let base = dirname(path);
  while (!existsSync(base) && dirname(base) !== base) base = dirname(base);
  const pattern = relative(base, path).split(sep).join("/");
  return new vscode.RelativePattern(base, pattern);
}

function applyDisplayState(
  item: vscode.StatusBarItem,
  state: DisplayState,
): void {
  item.backgroundColor = undefined;
  if (state.kind === "checking") {
    item.text = "$(sync~spin) CruxCue: Checking";
    item.tooltip = "Checking the working-change receipt locally.";
    return;
  }
  if (state.kind === "preparing") {
    item.text = "$(sync~spin) CruxCue: Preparing questions";
    item.tooltip = "Analyzing the saved Change Set and preparing its questions.";
    return;
  }
  if (state.kind === "paused") {
    item.text = "$(debug-pause) CruxCue: Preparation stopped";
    item.tooltip = "Open CruxCue to resume question preparation.";
    return;
  }
  if (state.kind === "prepared") {
    const { result } = state;
    if (result.state === "questions_ready") {
      item.text =
        result.passed === 0
          ? `$(checklist) CruxCue: ${result.total} question${result.total === 1 ? "" : "s"} ready`
          : `$(checklist) CruxCue: ${result.passed} of ${result.total} passed`;
      item.tooltip = "Open CruxCue to continue the saved Understanding Check.";
      return;
    }
    if (result.state === "ready_to_commit") {
      item.text = "$(pass-filled) CruxCue: Ready to commit";
      item.tooltip = "The exact Change Set is verified and ready to commit.";
      return;
    }
    if (result.state === "provider_setup_required") {
      item.text = `$(plug) CruxCue: ${result.provider} setup needed`;
      item.tooltip = result.detail;
      return;
    }
    if (result.state === "consent_required") {
      item.text = "$(shield) CruxCue: Privacy decision needed";
      item.tooltip = "Open CruxCue to review the first remote-provider payload.";
      return;
    }
    item.text = "$(circle-slash) CruxCue: No supported change";
    item.tooltip = result.detail;
    return;
  }
  if (state.kind === "unavailable") {
    item.text = "$(circle-slash) CruxCue: Unavailable";
    item.tooltip = tooltip([PRODUCT_INFO.tagline, state.detail]);
    return;
  }

  const { status } = state;
  if (status.state === "valid") {
    item.text = "$(pass-filled) CruxCue: Ready";
    item.tooltip = tooltip([
      "**Commit gate ready**",
      `Receipt matches the reviewed unstaged Change Set \`${status.identity.changeId}\`.`,
      "No AI provider was contacted for this check.",
    ]);
    return;
  }
  if (status.state === "not_required") {
    item.text = "$(pass-filled) CruxCue: No check required";
    item.tooltip = tooltip([
      "**Commit allowed by deterministic policy**",
      ...status.risk.reasons,
      "The commit hook will record a signed PolicySkipEvent instead of a pass receipt.",
    ]);
    return;
  }

  item.backgroundColor = new vscode.ThemeColor(
    status.state === "invalid"
      ? "statusBarItem.errorBackground"
      : "statusBarItem.warningBackground",
  );
  item.text =
    status.state === "invalid"
      ? "$(error) CruxCue: Receipt invalidated"
      : "$(shield) CruxCue: Check required";
  item.tooltip = tooltip([
    status.state === "invalid"
      ? "**Receipt invalidated**"
      : "**Understanding Check required**",
    ...status.reasons.map((reason) => reasonLabel(reason)),
    `Current change: \`${status.identity.changeId}\``,
  ]);
}

function statusMessage(state: DisplayState): {
  readonly severity: "information" | "warning" | "error";
  readonly message: string;
} {
  if (state.kind === "checking") {
    return { severity: "information", message: "Checking CruxCue status…" };
  }
  if (state.kind === "preparing") {
    return { severity: "information", message: "Preparing CruxCue questions…" };
  }
  if (state.kind === "paused") {
    return { severity: "information", message: "CruxCue question preparation is stopped." };
  }
  if (state.kind === "prepared") {
    const { result } = state;
    if (result.state === "questions_ready") {
      return {
        severity: "information",
        message: `${result.total} CruxCue question${result.total === 1 ? " is" : "s are"} ready.`,
      };
    }
    if (result.state === "ready_to_commit") {
      return { severity: "information", message: "This Change Set is ready to commit." };
    }
    if (result.state === "provider_setup_required") {
      return { severity: "warning", message: result.detail };
    }
    if (result.state === "consent_required") {
      return { severity: "warning", message: "Open CruxCue for the repository's first privacy decision." };
    }
    return { severity: "warning", message: result.detail };
  }
  if (state.kind === "unavailable") {
    return {
      severity: "warning",
      message: `CruxCue unavailable: ${state.detail}`,
    };
  }
  if (state.status.state === "valid") {
    return {
      severity: "information",
      message: "CruxCue receipt is valid for the exact reviewed unstaged Change Set.",
    };
  }
  if (state.status.state === "not_required") {
    return {
      severity: "information",
      message: `No Understanding Check is required: ${state.status.risk.reasons.join(" ")}`,
    };
  }
  return {
    severity: state.status.state === "invalid" ? "error" : "warning",
    message: state.status.reasons.map((reason) => reasonLabel(reason)).join(" "),
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const legacyExtension = conflictingExtension(vscode.extensions.all.map(extension => extension.id));
  if (legacyExtension !== undefined) {
    const explain = async (): Promise<void> => {
      const action = await vscode.window.showWarningMessage(
        "An older change-review extension is installed. CruxCue preparation is paused to prevent duplicate reviews. Uninstall the older extension, reload VS Code, then run CruxCue: Initialize Repository to migrate hooks. Existing review receipts will require a fresh review.",
        "Manage older extension",
      );
      if (action !== undefined) await vscode.commands.executeCommand("workbench.extensions.search", `@id:${legacyExtension}`);
    };
    // Keep all entry points safe while the other extension may still be running.
    for (const { command } of context.extension.packageJSON.contributes.commands as { command: string }[]) {
      context.subscriptions.push(vscode.commands.registerCommand(command, explain));
    }
    await explain();
    return;
  }

  const statusItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100,
  );
  statusItem.name = PRODUCT_INFO.name;
  statusItem.command = "cruxcue.openWorkflow";
  statusItem.show();

  let currentState: DisplayState = {
    kind: "unavailable",
    detail: "Choose a repository with CruxCue: Select Repository.",
  };
  let refreshGeneration = 0;
  let refreshTimer: NodeJS.Timeout | undefined;
  const preparationOutput = vscode.window.createOutputChannel("CruxCue preparation");
  context.subscriptions.push(preparationOutput);
  const preparationSchedule = new PreparationSchedule();
  let preparationController: AbortController | undefined;
  let preparationGeneration = 0;
  let preparationPaused = context.workspaceState.get<boolean>(
    "cruxcue.preparationPaused",
    false,
  );
  const preparationFailures = new PreparationFailures(
    context.workspaceState.get<Record<string, string>>("cruxcue.preparationFailures"),
    value => context.workspaceState.update("cruxcue.preparationFailures", value),
  );
  let watcherGeneration = 0;
  let fileWatchers: vscode.Disposable[] = [];

  const workspaceDirectory = selectedRepository;
  const switchRepository = async (root: string): Promise<void> => {
    if (root === workspaceDirectory()) return;
    preparationGeneration += 1;
    refreshGeneration += 1;
    preparationController?.abort();
    preparationSchedule.cancel();
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    WorkflowPanel.closeForRepositoryChange();
    setSelectedRepository(root);
    await context.workspaceState.update("cruxcue.repositoryRoot", root);
    await WorkflowPanel.restoreActiveSelection(context, root);
    await configureFileWatchers();
    await refresh(false);
  };
  const ensureRepository = async (): Promise<string | undefined> => {
    if (workspaceDirectory() !== undefined) return workspaceDirectory();
    const root = await chooseRepository();
    if (root !== undefined) await switchRepository(root);
    return root;
  };

  const refresh = async (showMessage: boolean): Promise<void> => {
    const generation = ++refreshGeneration;
    const workingDirectory = workspaceDirectory();
    if (workingDirectory === undefined) {
      currentState = {
        kind: "unavailable",
        detail: "Choose a repository with CruxCue: Select Repository.",
      };
      applyDisplayState(statusItem, currentState);
    } else {
      if (showMessage) applyDisplayState(statusItem, { kind: "checking" });
      try {
        const selection = await WorkflowPanel.refreshActiveSelection(
          context,
          workingDirectory,
        );
        const status =
          selection.regions !== undefined
            ? await withSelectedWorkingTreeRegionCandidateIndex(
                workingDirectory,
                selection.regions,
                async ({ repositoryRoot, environment }) => {
                  const [analysis, policy] = await Promise.all([
                    analyzeStagedChanges(repositoryRoot, { environment }),
                    loadRepositoryPolicy(repositoryRoot, { environment }),
                  ]);
                  return await checkReceiptStatusForAnalysis(analysis, policy);
                },
              )
            : selection.paths === undefined
            ? await checkWorkingTreeReceiptStatus(workingDirectory)
            : await withSelectedWorkingTreeCandidateIndex(
                workingDirectory,
                selection.paths,
                async ({ repositoryRoot, environment }) => {
                  const [analysis, policy] = await Promise.all([
                    analyzeStagedChanges(repositoryRoot, { environment }),
                    loadRepositoryPolicy(repositoryRoot, { environment }),
                  ]);
                  return await checkReceiptStatusForAnalysis(analysis, policy);
                },
              );
        if (generation !== refreshGeneration) return;
        if (
          status.state === "valid" ||
          status.state === "not_required"
        ) {
          currentState = { kind: "gate", status };
        } else {
          const prepared = await inspectPreparedCheck(
            context,
            workingDirectory,
            selection,
          );
          if (generation !== refreshGeneration) return;
          currentState =
            prepared === undefined
              ? { kind: "gate", status }
              : { kind: "prepared", result: prepared };
        }
      } catch (error) {
        if (generation !== refreshGeneration) return;
        currentState = {
          kind: "unavailable",
          detail: error instanceof Error ? error.message : String(error),
        };
      }
      const failure = preparationFailures.get(workingDirectory);
      if (failure) {
        if (currentState.kind === "prepared" || (currentState.kind === "gate" && ["valid", "not_required"].includes(currentState.status.state))) {
          // A verified result prepared elsewhere supersedes an old failure;
          // clearing it does not start another remote attempt.
          await preparationFailures.retry(workingDirectory);
        } else {
          currentState = { kind: "unavailable", detail: failure };
          WorkflowPanel.current?.backgroundPreparationFailed(failure);
        }
      }
      applyDisplayState(statusItem, currentState);
    }

    if (showMessage) {
      const display = statusMessage(currentState);
      if (display.severity === "error") {
        await vscode.window.showErrorMessage(display.message);
      } else if (display.severity === "warning") {
        await vscode.window.showWarningMessage(display.message);
      } else {
        await vscode.window.showInformationMessage(display.message);
      }
    }
  };

  let refreshingStatus = false;
  const scheduleRefresh = (savedEdit = false): void => {
    // Git notifications during a private-index read or an AI run are not new
    // edits. Real saves cancel the run below; its final identity check covers
    // edits made by other programs.
    if (preparationController !== undefined) return;
    if (refreshTimer !== undefined) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void (async () => {
        if (refreshingStatus) return;
        refreshingStatus = true;
        try { await WorkflowPanel.current?.repositoryChanged(); await refresh(false); }
        finally { refreshingStatus = false; }
      })();
    }, 150);
    // The built-in Git extension also emits repository changes while CruxCue
    // constructs and removes its private candidate index. Those notifications
    // do not necessarily mean the working Change Set changed. Let an active
    // preparation finish: prepareCheckInBackground re-captures the identity
    // before saving and safely rejects a genuinely stale result.
    if (preparationController === undefined && !preparationPaused &&
        !preparationFailures.get(workspaceDirectory() ?? "")) {
      preparationSchedule.queue(() => { void prepareQuestions(false); },
        repositoryConfiguration(workspaceDirectory()).get<number>("preparationQuietPeriodMs", 5_000), savedEdit);
    }
  };

  const prepareQuestions = async (showErrors: boolean): Promise<void> => {
    const workingDirectory = workspaceDirectory();
    if (workingDirectory === undefined) return;
    // Git notifications and opening the panel must not restart a failed request.
    const failure = preparationFailures.get(workingDirectory);
    if (failure && !showErrors) {
      currentState = { kind: "unavailable", detail: failure };
      applyDisplayState(statusItem, currentState);
      WorkflowPanel.current?.backgroundPreparationFailed(failure);
      return;
    }
    if (preparationController !== undefined && !showErrors) return;
    if (showErrors) await preparationFailures.retry(workingDirectory);
    if (preparationPaused) {
      currentState = { kind: "paused" };
      applyDisplayState(statusItem, currentState);
      WorkflowPanel.current?.backgroundPreparationPaused();
      return;
    }
    const generation = ++preparationGeneration;
    preparationController?.abort();
    const controller = new AbortController();
    preparationController = controller;
    let superseded = false;
    try {
      const selection = await WorkflowPanel.refreshActiveSelection(
        context,
        workingDirectory,
      );
      if (generation !== preparationGeneration || controller.signal.aborted) return;
      currentState = { kind: "preparing" };
      applyDisplayState(statusItem, currentState);
      WorkflowPanel.current?.backgroundPreparationStarted();
      const result = await prepareCheckInBackground(
        context,
        workingDirectory,
        selection,
        controller.signal,
        {
          progress: (stage, elapsedMs) => {
            if (generation === preparationGeneration && !controller.signal.aborted) WorkflowPanel.current?.backgroundPreparationProgress(stage, elapsedMs);
          },
          diagnostics: value => preparationOutput.appendLine(JSON.stringify(value)),
        },
      );
      if (generation !== preparationGeneration || controller.signal.aborted) return;
      WorkflowPanel.current?.backgroundPreparationFinished();
      currentState = { kind: "prepared", result };
      applyDisplayState(statusItem, currentState);
      await WorkflowPanel.current?.repositoryChanged();
      if (showErrors && result.state === "unsupported") {
        await vscode.window.showWarningMessage(result.detail);
      }
    } catch (error) {
      if (generation !== preparationGeneration || controller.signal.aborted) return;
      if (error instanceof PreparationSupersededError) {
        superseded = true;
        WorkflowPanel.current?.backgroundPreparationSettling();
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      // Set the latch before yielding; private-index notifications can arrive now.
      await preparationFailures.fail(workingDirectory, detail);
      if (generation !== preparationGeneration || controller.signal.aborted) return;
      currentState = { kind: "unavailable", detail };
      applyDisplayState(statusItem, currentState);
      WorkflowPanel.current?.backgroundPreparationFailed(detail);
      if (showErrors) await vscode.window.showErrorMessage(detail);
    } finally {
      if (preparationController === controller) {
        preparationController = undefined;
        if (controller.signal.aborted) WorkflowPanel.current?.backgroundPreparationSettling();
        if (superseded) scheduleRefresh();
      }
    }
  };

  const stopPreparation = async (): Promise<void> => {
    preparationPaused = true;
    preparationGeneration += 1;
    preparationSchedule.cancel();
    preparationController?.abort();
    preparationController = undefined;
    currentState = { kind: "paused" };
    applyDisplayState(statusItem, currentState);
    WorkflowPanel.current?.backgroundPreparationPaused();
    await context.workspaceState.update("cruxcue.preparationPaused", true);
  };

  const resumePreparation = async (): Promise<void> => {
    preparationPaused = false;
    await context.workspaceState.update(
      "cruxcue.preparationPaused",
      undefined,
    );
    WorkflowPanel.current?.backgroundPreparationStarted();
    await prepareQuestions(true);
  };

  const refreshGateStatusOnly = (): void => {
    void refresh(false);
  };

  const configureFileWatchers = async (): Promise<void> => {
    const generation = ++watcherGeneration;
    for (const watcher of fileWatchers) watcher.dispose();
    fileWatchers = [];
    const workingDirectory = workspaceDirectory();
    if (workingDirectory === undefined) return;

    try {
      const paths = await resolveGateWatchPaths(workingDirectory);
      if (generation !== watcherGeneration) return;
      for (const path of paths) {
        const handleChange = (): void => {
          scheduleRefresh();
          if (path.endsWith(`${sep}HEAD`)) void configureFileWatchers();
        };
        const watcher = vscode.workspace.createFileSystemWatcher(
          watchPattern(path),
        );
        watcher.onDidCreate(handleChange);
        watcher.onDidChange(handleChange);
        watcher.onDidDelete(handleChange);
        fileWatchers.push(watcher);
      }
    } catch {
      // The regular refresh presents repository-discovery errors to the user.
    }
  };

  const attachGitEvents = async (): Promise<void> => {
    const extension =
      vscode.extensions.getExtension<GitExtensionExports>("vscode.git");
    if (extension === undefined) return;
    try {
      const exports = extension.isActive
        ? extension.exports
        : await extension.activate();
      const api = exports.getAPI(1);
      const attach = (repository: GitRepository): void => {
        context.subscriptions.push(repository.state.onDidChange(() => scheduleRefresh()));
      };
      for (const repository of api.repositories) attach(repository);
      context.subscriptions.push(api.onDidOpenRepository(attach));
    } catch {
      // Direct Git metadata watchers remain active if the built-in Git API fails.
    }
  };

  const showStatus = vscode.commands.registerCommand(
    "cruxcue.showStatus",
    async () => await refresh(true),
  );
  const refreshStatus = vscode.commands.registerCommand(
    "cruxcue.refreshStatus",
    async () => {
      await configureFileWatchers();
      await refresh(true);
    },
  );
  const openWorkflow = vscode.commands.registerCommand(
    "cruxcue.openWorkflow",
    async () => {
      if (await ensureRepository() === undefined) return;
      const panel = await WorkflowPanel.createOrShow(
        context,
        refreshGateStatusOnly,
        stopPreparation,
        resumePreparation,
      );
      if (preparationPaused) panel.backgroundPreparationPaused();
      else void prepareQuestions(false);
    },
  );
  const createChangeSet = vscode.commands.registerCommand(
    "cruxcue.createChangeSet",
    async (...resources: unknown[]) => {
      const uris = selectedScmUris(resources);
      let workingDirectory: string;
      try {
        const root = await chooseRepository(uris.map((uri) => uri.fsPath));
        if (root === undefined) return;
        workingDirectory = root;
        await switchRepository(root);
      } catch (error) {
        await vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        return;
      }
      const paths = uris.map((uri) => relative(workingDirectory, uri.fsPath).split(sep).join("/"));
      if (paths.length === 0) {
        await vscode.window.showWarningMessage(
          "Select one or more files in the VS Code Changes section first.",
        );
        return;
      }
      const regions = await listWorkingTreeChangeRegions(
        workingDirectory,
        paths,
      );
      const selected = await vscode.window.showQuickPick(
        regions.map((region) => ({
          label: `${region.file}:${region.newStart}`,
          description: region.wholeFile
            ? "whole file"
            : `+${region.newLines} / -${region.oldLines}`,
          detail: region.preview,
          picked: true,
          region,
        })),
        {
          canPickMany: true,
          title: "Select changed regions for the CruxCue Change Set",
          placeHolder: "Every selected region is captured and committed exactly.",
          ignoreFocusOut: true,
        },
      );
      if (selected === undefined) return;
      if (selected.length === 0) {
        await vscode.window.showWarningMessage(
          "Select at least one changed region for the Change Set.",
        );
        return;
      }
      const selectedRegions: readonly WorkingTreeChangeRegion[] = selected.map(
        (item) => item.region,
      );
      await WorkflowPanel.setActiveSelection(
        context,
        [...new Set(selectedRegions.map((region) => region.file))],
        selectedRegions,
      );
      preparationPaused = false;
      await context.workspaceState.update(
        "cruxcue.preparationPaused",
        undefined,
      );
      await prepareQuestions(true);
    },
  );
  const setOpenRouterKey = vscode.commands.registerCommand(
    "cruxcue.setOpenRouterKey",
    async () => {
      await WorkflowPanel.setApiKey(context);
      await prepareQuestions(false);
    },
  );
  const configureAiProvider = vscode.commands.registerCommand(
    "cruxcue.configureAiProvider",
    async () => {
      const panel = await WorkflowPanel.createOrShow(
        context,
        refreshGateStatusOnly,
        stopPreparation,
        resumePreparation,
      );
      await panel.showSettings();
    },
  );
  const stopQuestionPreparation = vscode.commands.registerCommand(
    "cruxcue.stopPreparation",
    stopPreparation,
  );
  const resumeQuestionPreparation = vscode.commands.registerCommand(
    "cruxcue.resumePreparation",
    resumePreparation,
  );
  const analyzeCommand = vscode.commands.registerCommand(
    "cruxcue.analyzeStagedChanges",
    async () => {
      await WorkflowPanel.createOrShow(
        context,
        refreshGateStatusOnly,
        stopPreparation,
        resumePreparation,
      );
    },
  );
  const showMap = vscode.commands.registerCommand(
    "cruxcue.showChangeMap",
    async () => {
      await WorkflowPanel.createOrShow(
        context,
        refreshGateStatusOnly,
        stopPreparation,
        resumePreparation,
      );
    },
  );
  const verifyStaged = vscode.commands.registerCommand(
    "cruxcue.verifyStagedChanges",
    async () => await refresh(true),
  );
  const selectRepository = vscode.commands.registerCommand("cruxcue.selectRepository", async (directory?: vscode.Uri) => {
    const root = directory?.scheme === "file" ? await resolveRepositoryRoot(directory.fsPath) : await chooseRepository();
    if (root !== undefined) await switchRepository(root);
    return root;
  });
  const runSetup = async (command: "init" | "install-hooks"): Promise<void> => {
    const root = await ensureRepository();
    if (root === undefined) return;
    const task = new vscode.Task(
      { type: "cruxcue", command }, vscode.TaskScope.Workspace,
      `CruxCue ${command}`, "CruxCue",
      new vscode.ProcessExecution("node", [join(context.extensionPath, "dist", "cli.js"), command], { cwd: root }),
    );
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated };
    await vscode.tasks.executeTask(task);
  };
  const initializeRepository = vscode.commands.registerCommand("cruxcue.initializeRepository", () => runSetup("init"));
  const repairHooks = vscode.commands.registerCommand("cruxcue.repairHooks", () => runSetup("install-hooks"));
  const bypassGate = vscode.commands.registerCommand(
    "cruxcue.bypassGate",
    async () => {
      const workingDirectory = workspaceDirectory();
      if (workingDirectory === undefined) {
        await vscode.window.showWarningMessage("Open a Git workspace first.");
        return;
      }
      const acknowledgement = await vscode.window.showWarningMessage(
        "Authorize one unverified commit attempt for the exact unstaged changes? This is audited and is not a pass.",
        { modal: true },
        "Acknowledge and continue",
      );
      if (acknowledgement === undefined) return;
      const reason = await vscode.window.showInputBox({
        title: "CruxCue one-use bypass reason",
        prompt: "At least 10 characters. Stored in the signed local audit history.",
        ignoreFocusOut: true,
        validateInput: (value) =>
          value.trim().length < 10 ? "Enter at least 10 characters." : undefined,
      });
      if (reason === undefined) return;
      const [candidate, key] = await Promise.all([
        withWorkingTreeCandidateIndex(
          workingDirectory,
          async ({ repositoryRoot, environment }) => {
            const [snapshot, policy] = await Promise.all([
              analyzeStagedChanges(repositoryRoot, { environment }),
              loadRepositoryPolicy(repositoryRoot, { environment }),
            ]);
            return { snapshot, policy };
          },
        ),
        loadOrCreateSigningKey(workingDirectory),
      ]);
      const authorization = createCommitBypassAuthorization(
        candidate.snapshot.identity,
        key,
        {
          riskLevel: candidate.snapshot.risk.level,
          reason,
          policy: candidate.policy.enforcement,
        },
      );
      await replaceCommitBypassAuthorization(
        workingDirectory,
        authorization,
        key,
      );
      scheduleRefresh();
      await vscode.window.showWarningMessage(
        `One-use bypass armed until ${authorization.expiresAt}. It will be consumed only by the exact matching commit attempt.`,
      );
    },
  );
  const showHistory = vscode.commands.registerCommand(
    "cruxcue.showHistory",
    async () => {
      const workingDirectory = workspaceDirectory();
      if (workingDirectory === undefined) {
        await vscode.window.showWarningMessage("Open a Git workspace first.");
        return;
      }
      const [receipts, evidence, signingKey, commitBypasses, pushBypasses, policySkips, replacements, profile, metrics] =
        await Promise.all([
          listVerificationReceipts(workingDirectory),
          listUnderstandingEvidence(workingDirectory),
          loadSigningKey(workingDirectory).catch(() => undefined),
          listBypassAuditEvents(workingDirectory),
          listPushBypassAuditEvents(workingDirectory),
          listPolicySkipEvents(workingDirectory),
          listQuestionReplacementEvents(workingDirectory),
          buildLearningProfile(workingDirectory),
          buildWorkflowFrictionMetrics(workingDirectory),
        ]);
      const output = vscode.window.createOutputChannel("CruxCue History");
      output.clear();
      output.appendLine(`Receipts: ${receipts.length}`);
      for (const receipt of receipts) {
        output.appendLine(
          `${receipt.createdAt} PASS ${receipt.changeId} risk=${receipt.riskLevel}`,
        );
      }
      output.appendLine("");
      output.appendLine(`Completed Understanding Checks: ${evidence.length}`);
      for (const record of evidence) {
        const signatureValid =
          signingKey !== undefined &&
          verifyUnderstandingEvidenceSignature(record, signingKey);
        output.appendLine("");
        output.appendLine(
          `${record.completedAt} PASS branch=${record.branch} risk=${record.riskLevel} signature=${signatureValid ? "valid" : "invalid"}`,
        );
        output.appendLine(`Change: ${record.changeId}`);
        for (const [index, answer] of record.answers.entries()) {
          const submitted =
            answer.submission.type === "free_text"
              ? answer.submission.answer
              : answer.submission.answerIds
                  .map((answerId) => {
                    const choices =
                      answer.question.type === "selection"
                        ? answer.question.options
                        : answer.question.type === "ordering"
                          ? answer.question.steps
                          : [];
                    return (
                      choices.find((choice) => choice.id === answerId)?.label ??
                      answerId
                    );
                  })
                  .join(" → ");
          output.appendLine(`  Q${index + 1}: ${answer.question.question}`);
          output.appendLine(`  A${index + 1}: ${submitted}`);
          output.appendLine(
            `  Result: ${answer.evaluation.feedback}` +
              `${answer.answerRevealed ? " · answer was revealed" : ""}` +
              `${answer.hintLevelsUsed.length > 0 ? ` · hints ${answer.hintLevelsUsed.join(",")}` : ""}`,
          );
        }
      }
      output.appendLine("");
      output.appendLine(`Commit bypass events: ${commitBypasses.length}`);
      output.appendLine(`Push bypass events: ${pushBypasses.length}`);
      output.appendLine(`Policy skips: ${policySkips.length}`);
      output.appendLine(`Question replacements: ${replacements.length}`);
      output.appendLine(
        `Learning: ${profile.totalAttempts} attempt(s), ${profile.concepts.length} concept(s)`,
      );
      output.appendLine("Local friction metrics:");
      output.appendLine(
        `  Median time to unlock: ${metrics.medianTimeToUnlockSeconds === null ? "not enough data" : `${metrics.medianTimeToUnlockSeconds}s`}`,
      );
      output.appendLine(`  Invalid-question reports: ${metrics.invalidQuestionReports}`);
      output.appendLine(`  Replacement rate: ${Math.round(metrics.questionReplacementRate * 100)}%`);
      output.appendLine(`  Bypass rate: ${Math.round(metrics.bypassRate * 100)}%`);
      output.appendLine(`  Completed in main view: ${Math.round(metrics.completedInMainViewRate * 100)}%`);
      output.show(true);
      context.subscriptions.push(output);
    },
  );
  const openConfiguration = vscode.commands.registerCommand(
    "cruxcue.openConfiguration",
    async () => {
      const workingDirectory = workspaceDirectory();
      if (workingDirectory === undefined) {
        await vscode.window.showWarningMessage("Open a Git workspace first.");
        return;
      }
      const configuration = vscode.Uri.joinPath(
        vscode.Uri.file(workingDirectory),
        ".cruxcue.yml",
      );
      try {
        await vscode.workspace.fs.stat(configuration);
        await vscode.window.showTextDocument(
          await vscode.workspace.openTextDocument(configuration),
        );
      } catch {
        const choice = await vscode.window.showWarningMessage(
          "No .cruxcue.yml exists yet. Initialize the repository with the CLI first.",
          "Open CruxCue Settings",
        );
        if (choice !== undefined) {
          await vscode.commands.executeCommand(
            "workbench.action.openSettings",
            "@ext:teatosun.cruxcue",
          );
        }
      }
    },
  );
  const deleteData = vscode.commands.registerCommand(
    "cruxcue.deleteLocalData",
    async () => {
      const workingDirectory = workspaceDirectory();
      if (workingDirectory === undefined) {
        await vscode.window.showWarningMessage("Open a Git workspace first.");
        return;
      }
      const confirmation = await vscode.window.showWarningMessage(
        "Delete all local CruxCue checks, receipts, history, consent records, bypasses, and signing material for this repository? Installed hooks remain fail-closed.",
        { modal: true },
        "Delete local data",
      );
      if (confirmation !== "Delete local data") return;
      const result = await deleteLocalData(workingDirectory);
      await refresh(false);
      await WorkflowPanel.current?.repositoryChanged();
      await vscode.window.showInformationMessage(
        `Deleted CruxCue data from ${result.deletedDirectories.length} local storage location(s). Run cruxcue init before committing.`,
      );
    },
  );
  const foldersChanged = vscode.workspace.onDidChangeWorkspaceFolders(async () => {
    preparationGeneration += 1;
    refreshGeneration += 1;
    preparationController?.abort();
    WorkflowPanel.closeForRepositoryChange();
    setSelectedRepository(undefined);
    await context.workspaceState.update("cruxcue.repositoryRoot", undefined);
    await configureFileWatchers();
    await refresh(false);
  });
  const documentSaved = vscode.workspace.onDidSaveTextDocument(document => {
    const root = workspaceDirectory();
    if (!root || document.uri.scheme !== "file") return;
    const path = relative(root, document.uri.fsPath);
    if (path === ".." || path.startsWith(`..${sep}`) || path.startsWith(sep)) return;
    // A real editor save can supersede a snapshot; Git metadata notifications
    // alone cannot. Debounce saves before starting any new paid work.
    if (preparationController) {
      preparationGeneration++;
      preparationController.abort();
      preparationController = undefined;
      WorkflowPanel.current?.backgroundPreparationSettling();
    }
    scheduleRefresh(true);
  });
  const configurationChanged = vscode.workspace.onDidChangeConfiguration(
    (event) => {
      if (
        event.affectsConfiguration("cruxcue.aiProvider") ||
        event.affectsConfiguration("cruxcue.openrouterModel") ||
        event.affectsConfiguration("cruxcue.codexModel") ||
        event.affectsConfiguration("cruxcue.codexExecutablePath") ||
        event.affectsConfiguration("cruxcue.providerTimeoutMs")
      ) {
        void WorkflowPanel.current?.repositoryChanged();
        scheduleRefresh();
      }
    },
  );
  const watcherDisposal: vscode.Disposable = {
    dispose(): void {
      watcherGeneration += 1;
      for (const watcher of fileWatchers) watcher.dispose();
      fileWatchers = [];
      if (refreshTimer !== undefined) clearTimeout(refreshTimer);
      preparationSchedule.cancel();
      preparationController?.abort();
    },
  };

  context.subscriptions.push(
    statusItem,
    showStatus,
    refreshStatus,
    openWorkflow,
    createChangeSet,
    setOpenRouterKey,
    configureAiProvider,
    stopQuestionPreparation,
    resumeQuestionPreparation,
    analyzeCommand,
    showMap,
    verifyStaged,
    selectRepository,
    initializeRepository,
    repairHooks,
    bypassGate,
    showHistory,
    openConfiguration,
    deleteData,
    foldersChanged,
    configurationChanged,
    documentSaved,
    watcherDisposal,
  );
  applyDisplayState(statusItem, { kind: "checking" });
  const availableRoots = await workspaceRepositories();
  const savedRoot = context.workspaceState.get<string>("cruxcue.repositoryRoot");
  setSelectedRepository(savedRoot !== undefined && availableRoots.includes(savedRoot)
    ? savedRoot : availableRoots.length === 1 ? availableRoots[0] : undefined);
  const initialDirectory = workspaceDirectory();
  if (initialDirectory !== undefined) {
    await WorkflowPanel.restoreActiveSelection(context, initialDirectory);
  }
  await Promise.all([configureFileWatchers(), attachGitEvents(), refresh(false)]);
  if (initialDirectory !== undefined) scheduleRefresh();
}

export function deactivate(): void {}
