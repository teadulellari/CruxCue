#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import {
  ActiveCheckNotFoundError,
  ActiveCheckSessionSchema,
  analyzeStagedChanges,
  assertActiveCheckMatchesChange,
  buildQuestionContextPackage,
  buildLearningProfile,
  captureChangeIdentity,
  checkStagedReceiptStatus,
  checkCodexAvailability,
  CommitBypassNotFoundError,
  createCommitBypassAuthorization,
  createBranchSynthesis,
  createUnderstandingEvidence,
  createPushBypassAuthorization,
  CURRENT_QUESTION_STYLE_VERSION,
  createAiProvider,
  DEFAULT_CODEX_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  deleteLocalData,
  diagnoseLocalStateFailure,
  evaluateStructuredAnswer,
  evaluateUnderstandingAnswer,
  evaluateCommitGate,
  evaluatePushGate,
  exportLocalData,
  prepareUnderstandingReview,
  withPreparationBudget,
  GitCommandError,
  inspectPreCommitHook,
  inspectPrePushHook,
  initializeRepositoryPolicyFile,
  installPreCommitHook,
  installPrePushHook,
  issueVerificationReceipt,
  loadOrCreateSigningKey,
  listBypassAuditEvents,
  listQuestionFeedbackEvents,
  listLearningAttempts,
  listPolicySkipEvents,
  listPushBypassAuditEvents,
  listUnderstandingEvidence,
  loadCommitBypassAuthorization,
  loadPendingPush,
  loadRepositoryPolicy,
  loadSigningKey,
  loadVerificationReceipt,
  isAiProviderId,
  prepareCommitReverification,
  PRODUCT_INFO,
  loadActiveCheck,
  saveActiveCheck,
  saveRemoteProviderConsent,
  saveBranchSynthesis,
  saveUnderstandingEvidence,
  saveVerificationReceipt,
  replaceCommitBypassAuthorization,
  replacePushBypassAuthorization,
  removeCommitReverificationWorktree,
  resolveOutgoingPush,
  recordAnswerAttempt,
  recordLearningAttempt,
  recordWorkflowCompleted,
  recordWorkflowStarted,
  requiredBlockingQuestionsForRisk,
  SigningKeyNotFoundError,
  uninstallPreCommitHook,
  uninstallPrePushHook,
  validateCommitBypassForChange,
  validateReceiptForChange,
  VerificationReceiptNotFoundError,
  verifyBypassAuditEventSignature,
  verifyPolicySkipEventSignature,
  verifyPushBypassAuditEventSignature,
  verifyReceiptSignature,
  verifyUnderstandingEvidenceSignature,
  writePrivateFileAtomically,
  type AnswerSubmission,
  type ChangeIdentity,
  type AiProvider,
  type AiProviderId,
  type VerificationReceipt,
} from "@cruxcue/core";
import { configureJavaParserWasmPaths } from "@cruxcue/core/workflow";

configureJavaParserWasmPaths({
  runtime: join(__dirname, "assets", "web-tree-sitter.wasm"),
  java: join(__dirname, "assets", "tree-sitter-java.wasm"),
});

const configuredProvider = process.env.CRUXCUE_AI_PROVIDER?.trim() || "openrouter";
if (!isAiProviderId(configuredProvider)) {
  throw new Error(
    `Unsupported CRUXCUE_AI_PROVIDER: ${configuredProvider}. Use openrouter or codex.`,
  );
}
const AI_PROVIDER: AiProviderId = configuredProvider;
const AI_MODEL =
  process.env.CRUXCUE_AI_MODEL?.trim() ||
  (AI_PROVIDER === "openrouter"
    ? process.env.CRUXCUE_OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL
    : process.env.CRUXCUE_CODEX_MODEL?.trim() || DEFAULT_CODEX_MODEL);

function createCliProvider(model = AI_MODEL, signal?: AbortSignal): AiProvider {
  if (AI_PROVIDER === "codex") {
    return createAiProvider({
      provider: "codex",
      model,
      executablePath: process.env.CRUXCUE_CODEX_PATH?.trim() || "codex",
      ...(signal ? { signal } : {}),
    });
  }
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (apiKey === undefined || apiKey.length === 0) {
    throw new Error("OPENROUTER_API_KEY is required when CRUXCUE_AI_PROVIDER=openrouter.");
  }
  return createAiProvider({ provider: "openrouter", apiKey, model, ...(signal ? { signal } : {}) });
}

async function readAnswer(provided: string | undefined): Promise<string> {
  if (provided !== undefined) return provided;
  if (process.stdin.isTTY) {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      return await prompt.question("Your answer: ");
    } finally {
      prompt.close();
    }
  }

  process.stdin.setEncoding("utf8");
  let answer = "";
  for await (const chunk of process.stdin) answer += chunk;
  return answer;
}

async function readStandardInput(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input;
}

function printHelp(): void {
  process.stdout.write(
    `${PRODUCT_INFO.name} ${PRODUCT_INFO.version}\n${PRODUCT_INFO.tagline}\n\n` +
      "Commands:\n" +
      "  cruxcue analyze [--json]    Analyze staged changes in any text-based project\n" +
      "  cruxcue prepare-check [--json]  Preview context; never sends it\n" +
      "  cruxcue generate-question --confirm-send [--json]\n" +
      "                                Send previewed context and generate one question\n" +
      '  cruxcue answer [--confirm-send --answer "..."] [--choice id] [--order id,id] [--json]\n' +
      "                                Evaluate the active explanation, selection, or ordering question\n" +
      "  cruxcue issue-receipt [--json]  Issue from a passing evaluation\n" +
      "  cruxcue verify-staged [--json]  Verify the staged-change receipt\n" +
      "  cruxcue verify-push --remote name [--json]  Verify pre-push updates from stdin\n" +
      "  cruxcue init [--json]           Initialize key and commit hook\n" +
      "  cruxcue status [--json]         Show local workflow state\n" +
      "  cruxcue doctor [--json]         Diagnose setup and recovery problems\n" +
      "  cruxcue history [--json]        Show receipt and bypass audit history\n" +
      "  cruxcue profile [--json]        Show the local Learning Profile\n" +
      "  cruxcue export-data [--output file]  Export local records without the signing key\n" +
      "  cruxcue delete-data --confirm-delete Delete all local records and signing material\n" +
      "  cruxcue install-hooks [--json]  Install the pre-commit gate\n" +
      "  cruxcue uninstall-hooks [--json] Restore or remove the managed hook\n" +
      "  cruxcue policy [--json]         Show effective repository policy\n" +
      '  cruxcue bypass --reason "..." --acknowledge-unverified [--json]\n' +
      "                                Authorize one exact commit attempt\n" +
      '  cruxcue bypass-push --reason "..." --acknowledge-unverified [--json]\n' +
      "                                Authorize the last exact blocked push once\n" +
      "  cruxcue summarize-push --intent ... --runtime ... --failure ... --rollback ... --validation ...\n" +
      "                                Sign a synthesis for configured high-risk outgoing work\n" +
      "  cruxcue prepare-reverify <commit> [--json]  Create an isolated exact-tree verification worktree\n" +
      "  cruxcue cleanup-reverify <path> --confirm-remove  Remove that prepared worktree\n" +
      "  cruxcue change-id [--json]  Show the canonical staged-change identity\n" +
      "  cruxcue --version           Show the installed version\n",
  );
}

async function main(args: readonly string[]): Promise<void> {
  const [command, ...options] = args;

  if (command === "--version" || command === "-v") {
    process.stdout.write(`${PRODUCT_INFO.version}\n`);
    return;
  }

  if (command === "change-id") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }

    const identity = await captureChangeIdentity(process.cwd());
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(identity, null, 2)}\n`);
      return;
    }

    process.stdout.write(
      `Repository: ${identity.repositoryRoot}\n` +
        `Branch: ${identity.branch}\n` +
        `Base commit: ${identity.baseCommitOid}\n` +
        `Index tree: ${identity.indexTreeOid}\n` +
        `Change ID: ${identity.changeId}\n`,
    );
    return;
  }

  if (command === "policy") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const repositoryPolicy = await loadRepositoryPolicy(process.cwd());
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(repositoryPolicy, null, 2)}\n`);
      return;
    }
    process.stdout.write(
      `Policy source: ${repositoryPolicy.source === "default" ? "built-in defaults" : repositoryPolicy.configPath}\n` +
        `Policy hash: ${repositoryPolicy.policyHash}\n` +
        `Receipt lifetime: ${repositoryPolicy.enforcement.receiptTtlMinutes} minutes\n` +
        `Blocking questions required: ${repositoryPolicy.enforcement.requiredBlockingQuestions}\n` +
        `Require all blocking passes: ${repositoryPolicy.enforcement.requireAllBlockingQuestionsPassed}\n` +
        `Require critical passes: ${repositoryPolicy.enforcement.requireCriticalQuestionsPassed}\n` +
        `High-risk paths: ${repositoryPolicy.enforcement.highRiskPaths.length}\n` +
        repositoryPolicy.enforcement.highRiskPaths
          .map((pattern) => `  ${pattern}\n`)
          .join("") +
        `Question counts (low/medium/high): ${repositoryPolicy.enforcement.lowRiskBlockingQuestions}/${repositoryPolicy.enforcement.mediumRiskBlockingQuestions}/${repositoryPolicy.enforcement.highRiskBlockingQuestions}\n` +
        `Push gate: ${repositoryPolicy.enforcement.pushGateEnabled ? "enabled" : "disabled"}\n` +
        `High-risk branch synthesis: ${repositoryPolicy.enforcement.requireBranchSummaryForHighRisk ? "required" : "not required"}\n` +
        `Privacy ignored paths: ${repositoryPolicy.ignoredPaths.length}\n` +
        repositoryPolicy.ignoredPaths.map((pattern) => `  ${pattern}\n`).join(""),
    );
    return;
  }

  if (command === "analyze") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }

    const snapshot = await analyzeStagedChanges(process.cwd());
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
      return;
    }

    process.stdout.write(
      `Change ID: ${snapshot.identity.changeId}\n` +
        `Risk: ${snapshot.risk.level}\n` +
        `${snapshot.risk.reasons.map((reason) => `Reason: ${reason}`).join("\n")}\n` +
        `Changed files: ${snapshot.changedFiles.length}\n`,
    );

    for (const change of snapshot.javaChanges) {
      const stereotype =
        change.springStereotype === undefined
          ? ""
          : ` @${change.springStereotype}`;
      process.stdout.write(
        `Java: ${change.className}.${change.symbolName}${stereotype} ` +
          `(${change.file}:${change.lineStart})\n`,
      );
    }
    for (const change of snapshot.sourceChanges.filter(
      (candidate) => candidate.analyzer !== "java",
    )) {
      process.stdout.write(
        `Source: ${change.symbol ?? "changed region"} [${change.language}] ` +
          `(${change.file}:${change.lineStart})\n`,
      );
    }
    for (const test of snapshot.relevantTests) {
      process.stdout.write(`Test: ${test.file}\n`);
    }
    return;
  }

  if (command === "prepare-check") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }

    const snapshot = await analyzeStagedChanges(process.cwd());
    try {
      const existing = await loadActiveCheck(snapshot.identity.repositoryRoot);
      if (existing.identity.changeId === snapshot.identity.changeId) {
        throw new Error(
          "An Understanding Check is already saved for this exact staged change. Continue that set instead of generating another one.",
        );
      }
    } catch (error) {
      if (!(error instanceof ActiveCheckNotFoundError)) throw error;
    }
    const context = await buildQuestionContextPackage(snapshot, {
      provider: AI_PROVIDER,
      model: AI_MODEL,
      goal: process.env.CRUXCUE_REVIEW_GOAL,
    });
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(context, null, 2)}\n`);
      return;
    }

    const redactionCount = context.snippets.reduce(
      (total, snippet) =>
        total +
        snippet.redactions.reduce(
          (snippetTotal, redaction) => snippetTotal + redaction.count,
          0,
        ),
      0,
    );
    process.stdout.write(
      "Understanding Check context preview (nothing was sent)\n" +
        `Provider/model: ${context.provider}/${context.model}\n` +
        `Change ID: ${context.changeId}\n` +
        `Approximate payload: ${context.approximateBytes} bytes\n` +
        `Redactions: ${redactionCount}\n` +
        `Included snippets: ${context.snippets.length}\n`,
    );
    for (const snippet of context.snippets) {
      process.stdout.write(
        `  ${snippet.kind}: ${snippet.file}:${snippet.lineStart}-${snippet.lineEnd}` +
          `${snippet.symbol === undefined ? "" : ` (${snippet.symbol})`}\n`,
      );
    }
    for (const file of context.excludedFiles) {
      process.stdout.write(`  excluded: ${file}\n`);
    }
    process.stdout.write(
      `Use --json to inspect the exact content. The configured ${AI_PROVIDER} provider will receive the redacted payload; its account privacy settings and terms still apply.\n` +
        "Run generate-question --confirm-send to explicitly approve this request.\n",
    );
    return;
  }

  if (command === "generate-question") {
    const supportedOptions = new Set(["--json", "--confirm-send"]);
    const unsupportedOptions = options.filter(
      (option) => !supportedOptions.has(option),
    );
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    if (!options.includes("--confirm-send")) {
      throw new Error(
        "Remote context sharing was not approved. Run prepare-check first, then add --confirm-send for this one request.",
      );
    }
    const snapshot = await analyzeStagedChanges(process.cwd());
    const context = await buildQuestionContextPackage(snapshot, {
      provider: AI_PROVIDER,
      model: AI_MODEL,
      goal: process.env.CRUXCUE_REVIEW_GOAL,
    });
    const repositoryPolicy = await loadRepositoryPolicy(
      snapshot.identity.repositoryRoot,
    );
    await saveRemoteProviderConsent(
      snapshot.identity.repositoryRoot,
      context.provider,
      repositoryPolicy,
      new Date(),
      context,
    );
    const requiredQuestionCount = requiredBlockingQuestionsForRisk(repositoryPolicy.enforcement, context.risk.level);
    const { thesis, reviewPlan, questions } = await withPreparationBudget(undefined, Number(process.env.CRUXCUE_PREPARATION_TIMEOUT_MS ?? 90_000), signal =>
      prepareUnderstandingReview(context, {
        workingDirectory: snapshot.identity.repositoryRoot, policy: repositoryPolicy,
        requiredQuestions: requiredQuestionCount, signal,
        createProvider: async () => createCliProvider(AI_MODEL, signal),
      }));
    const latestIdentity = await captureChangeIdentity(snapshot.identity.repositoryRoot);
    if (latestIdentity.changeId !== snapshot.identity.changeId) throw new Error("The staged change moved during preparation. Prepare the current change again.");
    const question = questions[0];
    if (question === undefined) {
      throw new Error("No Understanding Check was generated.");
    }
    const activeSession = ActiveCheckSessionSchema.parse({
        version: 1,
        identity: snapshot.identity,
        context,
        thesis,
        reviewPlan,
        question,
        questions,
        questionStyleVersion: CURRENT_QUESTION_STYLE_VERSION,
        questionSetId: randomUUID(),
        createdAt: new Date().toISOString(),
        replacementCount: 0,
      });
    await saveActiveCheck(snapshot.identity.repositoryRoot, activeSession);
    await recordWorkflowStarted(
      snapshot.identity.repositoryRoot,
      activeSession,
      "cli",
    ).catch(() => undefined);
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ questions }, null, 2)}\n`);
      return;
    }
    const instruction =
      'Answer with: cruxcue answer --answer "your explanation" --confirm-send';
    process.stdout.write(
      `Understanding Check 1/${questions.length} [${question.knowledgeArea}]\n${question.question}\n${instruction}\n`,
    );
    return;
  }

  if (command === "answer") {
    let answer: string | undefined;
    const choices: string[] = [];
    let order: string[] | undefined;
    let json = false;
    let confirmed = false;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === "--json") {
        json = true;
      } else if (option === "--confirm-send") {
        confirmed = true;
      } else if (option === "--answer") {
        if (answer !== undefined) {
          throw new Error("--answer can only be provided once.");
        }
        answer = options[index + 1];
        if (answer === undefined) {
          throw new Error("--answer requires a value.");
        }
        index += 1;
      } else if (option === "--choice") {
        const choice = options[index + 1]?.trim();
        if (choice === undefined || choice.length === 0) {
          throw new Error("--choice requires an option ID.");
        }
        choices.push(choice);
        index += 1;
      } else if (option === "--order") {
        if (order !== undefined) {
          throw new Error("--order can only be provided once.");
        }
        const value = options[index + 1];
        if (value === undefined) {
          throw new Error("--order requires comma-separated step IDs.");
        }
        order = value
          .split(",")
          .map((step) => step.trim())
          .filter((step) => step.length > 0);
        index += 1;
      } else {
        throw new Error(`Unknown option: ${String(option)}`);
      }
    }

    const session = await loadActiveCheck(process.cwd());
    const currentIdentity = await captureChangeIdentity(process.cwd());
    assertActiveCheckMatchesChange(session, currentIdentity);
    let rawEvaluation;
    let submission: AnswerSubmission;
    if (session.question.type === "free_text") {
      if (!confirmed) {
        throw new Error(
          "The answer and cited evidence were not sent. Add --confirm-send to approve this one evaluation request.",
        );
      }
      if (session.context.provider !== AI_PROVIDER) {
        throw new Error(
          `The active check uses ${session.context.provider}, but the CLI is configured for ${AI_PROVIDER}. Set CRUXCUE_AI_PROVIDER=${session.context.provider} and retry.`,
        );
      }
      answer = await readAnswer(answer);
      if (answer.trim().length === 0) {
        throw new Error(
          'Provide an answer interactively, on standard input, or with --answer "your explanation".',
        );
      }
      const provider = createCliProvider(session.context.model);
      rawEvaluation = await evaluateUnderstandingAnswer(
        session.context,
        session.question,
        answer,
        provider,
      );
      submission = { type: "free_text", answer: answer.trim() };
    } else if (session.question.type === "selection") {
      if (choices.length === 0) {
        throw new Error(
          `Choose ${session.question.multiple ? "one or more options" : "one option"} with --choice <id>. Valid IDs: ${session.question.options.map((option) => option.id).join(", ")}.`,
        );
      }
      if (!session.question.multiple && choices.length !== 1) {
        throw new Error("This question accepts exactly one --choice.");
      }
      rawEvaluation = evaluateStructuredAnswer(session.question, choices);
      submission = { type: "structured", answerIds: choices };
    } else {
      if (order === undefined || order.length === 0) {
        throw new Error(
          `Provide every step with --order <comma-separated-ids>. Valid IDs: ${session.question.steps.map((step) => step.id).join(", ")}.`,
        );
      }
      rawEvaluation = evaluateStructuredAnswer(session.question, order);
      submission = { type: "structured", answerIds: order };
    }
    const recorded = recordAnswerAttempt(
      session,
      rawEvaluation,
      new Date().toISOString(),
      { submission },
    );
    const evaluation = recorded.evaluation;
    const evaluatedSession = recorded.session;
    await saveActiveCheck(currentIdentity.repositoryRoot, evaluatedSession);
    await recordLearningAttempt(
        currentIdentity.repositoryRoot,
        session,
        recorded,
      ).catch(() => undefined);
    let receipt;
    if (
      evaluation.passed &&
      session.question.blocking &&
      recorded.completed
    ) {
      const [signingKey, repositoryPolicy] = await Promise.all([
        loadOrCreateSigningKey(currentIdentity.repositoryRoot),
        loadRepositoryPolicy(currentIdentity.repositoryRoot),
      ]);
      receipt = issueVerificationReceipt(
        evaluatedSession,
        currentIdentity,
        signingKey,
        {
          toolVersion: PRODUCT_INFO.version,
          policy: repositoryPolicy.enforcement,
          createdAt: evaluatedSession.evaluation!.evaluatedAt,
        },
      );
      const evidence = createUnderstandingEvidence(
        evaluatedSession,
        receipt,
        signingKey,
      );
      await Promise.all([
        saveVerificationReceipt(currentIdentity.repositoryRoot, receipt),
        saveUnderstandingEvidence(currentIdentity.repositoryRoot, evidence),
      ]);
      await recordWorkflowCompleted(
        currentIdentity.repositoryRoot,
        evaluatedSession,
        "cli",
        false,
        new Date(receipt.createdAt),
      ).catch(() => undefined);
    }

    if (json) {
      process.stdout.write(
        `${JSON.stringify({ evaluation, nextQuestion: recorded.advancedToNextQuestion ? evaluatedSession.question : null, receipt: receipt ?? null }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(
        `${evaluation.passed ? "PASS" : "NOT YET"}: ${evaluation.feedback}\n` +
          `${evaluation.hint === undefined ? "" : `Hint: ${evaluation.hint}\n`}` +
          `${recorded.hintLevel === undefined ? "" : `Hint level: ${recorded.hintLevel}/3\n`}` +
          `${evaluation.passed && !session.question.blocking ? recorded.advancedToNextQuestion ? "Optional coaching saved; the first required question is now open.\n" : "Optional coaching saved; no required question is available. Use a one-use bypass if the check cannot be corrected.\n" : ""}` +
          `${recorded.advancedToNextQuestion ? `Next question [${evaluatedSession.question.knowledgeArea}]: ${evaluatedSession.question.question}\n` : ""}` +
          `${receipt === undefined ? "" : `Receipt issued for ${receipt.changeId}\n`}`,
      );
    }
    if (!evaluation.passed) process.exitCode = 2;
    return;
  }

  if (command === "issue-receipt") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const session = await loadActiveCheck(process.cwd());
    const identity = await captureChangeIdentity(process.cwd());
    assertActiveCheckMatchesChange(session, identity);
    const [signingKey, repositoryPolicy] = await Promise.all([
      loadOrCreateSigningKey(identity.repositoryRoot),
      loadRepositoryPolicy(identity.repositoryRoot),
    ]);
    const receipt = issueVerificationReceipt(
      session,
      identity,
      signingKey,
      {
        toolVersion: PRODUCT_INFO.version,
        policy: repositoryPolicy.enforcement,
        createdAt: session.evaluation!.evaluatedAt,
      },
    );
    const evidence = createUnderstandingEvidence(session, receipt, signingKey);
    await Promise.all([
      saveVerificationReceipt(identity.repositoryRoot, receipt),
      saveUnderstandingEvidence(identity.repositoryRoot, evidence),
    ]);
    await recordWorkflowCompleted(
      identity.repositoryRoot,
      session,
      "cli",
      false,
      new Date(receipt.createdAt),
    ).catch(() => undefined);
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Receipt issued\nChange ID: ${receipt.changeId}\nSignature: ${receipt.signature}\n`,
      );
    }
    return;
  }

  if (command === "verify-staged") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const [identity, receipt, signingKey, repositoryPolicy] = await Promise.all([
      captureChangeIdentity(process.cwd()),
      loadVerificationReceipt(process.cwd()),
      loadSigningKey(process.cwd()),
      loadRepositoryPolicy(process.cwd()),
    ]);
    const result = validateReceiptForChange(
      receipt,
      identity,
      signingKey,
      repositoryPolicy.enforcement,
    );
    if (options.includes("--json")) {
      process.stdout.write(
        `${JSON.stringify({ ...result, receipt, currentChangeId: identity.changeId }, null, 2)}\n`,
      );
    } else if (result.valid) {
      process.stdout.write(
        `VALID: receipt matches staged change ${identity.changeId}\n`,
      );
    } else {
      process.stdout.write(
        `INVALID: ${result.reasons.join(", ")}\n` +
          `Current change ID: ${identity.changeId}\n` +
          `Receipt change ID: ${receipt.changeId}\n`,
      );
    }
    if (!result.valid) process.exitCode = 1;
    return;
  }

  if (command === "verify-push") {
    let remote: string | undefined;
    let json = false;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === "--json") {
        json = true;
      } else if (option === "--remote") {
        if (remote !== undefined) throw new Error("--remote can only be provided once.");
        remote = options[index + 1];
        if (remote === undefined) throw new Error("--remote requires a name.");
        index += 1;
      } else {
        throw new Error(`Unknown option: ${String(option)}`);
      }
    }
    if (remote === undefined || remote.trim().length === 0) {
      throw new Error("verify-push requires --remote <name>.");
    }
    if (process.stdin.isTTY) {
      throw new Error(
        "verify-push reads Git's pre-push ref updates from standard input and is normally run by the managed hook.",
      );
    }
    const snapshot = await resolveOutgoingPush(
      process.cwd(),
      remote,
      await readStandardInput(),
    );
    const decision = await evaluatePushGate(process.cwd(), snapshot);
    if (json) {
      process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
    } else if (decision.allowed && decision.via === "bypass") {
      process.stdout.write(
        `PUSH BYPASS CONSUMED: ${decision.authorization?.authorizationId ?? "unknown"}\n` +
          `Exact outgoing set: ${snapshot.outgoingCommitSetHash}\n`,
      );
    } else if (decision.allowed) {
      process.stdout.write(
        decision.via === "no_outgoing_commits"
          ? "VALID: this update contains no outgoing commits.\n"
          : `VALID: ${decision.verifiedCommits.length} outgoing commit(s) match signed receipts.\n`,
      );
    } else {
      process.stderr.write("PUSH BLOCKED.\n");
      for (const item of decision.unverifiedCommits) {
        process.stderr.write(
          `  ${item.commit.oid}: ${item.reasons.join(", ")}\n` +
            `    Recovery: ${item.recovery}\n`,
        );
      }
      if (decision.summaryReasons.length > 0) {
        process.stderr.write(
          `  Branch synthesis: ${decision.summaryReasons.join(", ")}\n` +
            "    Recovery: run cruxcue summarize-push for the exact blocked outgoing set, then retry.\n",
        );
      }
      process.stderr.write(
        "Retry after re-verification, or explicitly authorize this exact blocked set with cruxcue bypass-push --reason \"...\" --acknowledge-unverified.\n",
      );
    }
    if (!decision.allowed) process.exitCode = 1;
    return;
  }

  if (command === "install-hooks") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const cliArgument = process.argv[1];
    if (cliArgument === undefined) {
      throw new Error("Could not resolve the CruxCue CLI entry point.");
    }
    const hookOptions = {
      nodePath: process.execPath,
      cliPath: resolve(cliArgument),
    };
    const [preCommit, prePush] = await Promise.all([
      installPreCommitHook(process.cwd(), hookOptions),
      installPrePushHook(process.cwd(), hookOptions),
    ]);
    const result = { preCommit, prePush };
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${preCommit.alreadyManaged ? "Updated" : "Installed"} CruxCue pre-commit hook: ${preCommit.hookPath}\n` +
          `${prePush.alreadyManaged ? "Updated" : "Installed"} CruxCue pre-push hook: ${prePush.hookPath}\n` +
          `${preCommit.backupPath === undefined ? "" : `Preserved existing pre-commit hook: ${preCommit.backupPath}\n`}` +
          `${prePush.backupPath === undefined ? "" : `Preserved existing pre-push hook: ${prePush.backupPath}\n`}`,
      );
    }
    return;
  }

  if (command === "uninstall-hooks") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const [preCommit, prePush] = await Promise.all([
      uninstallPreCommitHook(process.cwd()),
      uninstallPrePushHook(process.cwd()),
    ]);
    const result = { preCommit, prePush };
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Pre-commit: ${preCommit.alreadyUninstalled ? "not installed" : preCommit.restoredBackup ? "removed; original restored" : "removed"} (${preCommit.hookPath})\n` +
          `Pre-push: ${prePush.alreadyUninstalled ? "not installed" : prePush.restoredBackup ? "removed; original restored" : "removed"} (${prePush.hookPath})\n`,
      );
    }
    return;
  }

  if (command === "init") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const cliArgument = process.argv[1];
    if (cliArgument === undefined) {
      throw new Error("Could not resolve the CruxCue CLI entry point.");
    }
    const identity = await captureChangeIdentity(process.cwd());
    const hookOptions = {
      nodePath: process.execPath,
      cliPath: resolve(cliArgument),
    };
    const repositoryPolicyFile = await initializeRepositoryPolicyFile(identity.repositoryRoot);
    const [repositoryPolicy, signingKey, preCommitHook, prePushHook] = await Promise.all([
      loadRepositoryPolicy(identity.repositoryRoot),
      loadOrCreateSigningKey(identity.repositoryRoot),
      installPreCommitHook(identity.repositoryRoot, hookOptions),
      installPrePushHook(identity.repositoryRoot, hookOptions),
    ]);
    const result = {
      repositoryRoot: identity.repositoryRoot,
      repositoryId: identity.repositoryId,
      policyHash: repositoryPolicy.policyHash,
      signingKeyReady: signingKey.byteLength === 32,
      repositoryPolicyFile,
      hooks: { preCommit: preCommitHook, prePush: prePushHook },
    };
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `CruxCue initialized: ${identity.repositoryRoot}\n` +
          `Policy: ${repositoryPolicy.policyHash}\n` +
          `${repositoryPolicyFile.created ? `Created configuration: ${repositoryPolicyFile.configPath} (stage it when ready)\n` : `Configuration: ${repositoryPolicyFile.configPath}\n`}` +
          `Pre-commit hook: ${preCommitHook.hookPath}\n` +
          `Pre-push hook: ${prePushHook.hookPath}\n` +
          "Next: stage a source change and open the Change Flight Recorder.\n",
      );
    }
    return;
  }

  if (command === "status") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const identity = await captureChangeIdentity(process.cwd());
    const [repositoryPolicy, hook, pushHook, analysis] = await Promise.all([
      loadRepositoryPolicy(identity.repositoryRoot),
      inspectPreCommitHook(identity.repositoryRoot),
      inspectPrePushHook(identity.repositoryRoot),
      analyzeStagedChanges(identity.repositoryRoot),
    ]);

    let receipt: { state: string; reasons: readonly string[] };
    try {
      const gateStatus = await checkStagedReceiptStatus(identity.repositoryRoot);
      receipt = { state: gateStatus.state, reasons: gateStatus.reasons };
    } catch (error) {
      receipt = {
        state: "corrupt",
        reasons: [error instanceof Error ? error.message : String(error)],
      };
    }

    let activeCheck: { state: string; createdAt?: string };
    try {
      const session = await loadActiveCheck(identity.repositoryRoot);
      activeCheck = {
        state:
          session.identity.changeId === identity.changeId ? "current" : "stale",
        createdAt: session.createdAt,
      };
    } catch (error) {
      activeCheck =
        error instanceof ActiveCheckNotFoundError
          ? { state: "missing" }
          : { state: "corrupt" };
    }

    let bypass: { state: string; reasons: readonly string[]; expiresAt?: string };
    try {
      const [authorization, signingKey] = await Promise.all([
        loadCommitBypassAuthorization(identity.repositoryRoot),
        loadSigningKey(identity.repositoryRoot),
      ]);
      const validation = validateCommitBypassForChange(
        authorization,
        identity,
        signingKey,
        new Date(),
        repositoryPolicy.enforcement,
      );
      bypass = {
        state: validation.valid ? "armed" : "invalid",
        reasons: validation.reasons,
        expiresAt: authorization.expiresAt,
      };
    } catch (error) {
      bypass =
        error instanceof CommitBypassNotFoundError
          ? { state: "missing", reasons: [] }
          : {
              state: "corrupt",
              reasons: [error instanceof Error ? error.message : String(error)],
            };
    }

    const result = {
      repositoryRoot: identity.repositoryRoot,
      branch: identity.branch,
      changeId: identity.changeId,
      policyHash: repositoryPolicy.policyHash,
      risk: analysis.risk,
      hook,
      pushHook,
      activeCheck,
      receipt,
      bypass,
    };
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Repository: ${result.repositoryRoot}\n` +
          `Branch: ${result.branch}\n` +
          `Change ID: ${result.changeId}\n` +
          `Risk: ${analysis.risk.level} — ${analysis.risk.reasons.join("; ")}\n` +
          `Hook: ${hook.state} (${hook.manager})\n` +
          `Push hook: ${pushHook.state} (${pushHook.manager})\n` +
          `Understanding Check: ${activeCheck.state}\n` +
          `Receipt: ${receipt.state}${receipt.reasons.length === 0 ? "" : ` — ${receipt.reasons.join(", ")}`}\n` +
          `Bypass: ${bypass.state}${bypass.reasons.length === 0 ? "" : ` — ${bypass.reasons.join(", ")}`}\n`,
      );
    }
    return;
  }

  if (command === "doctor") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const checks: Array<{
      id: string;
      level: "pass" | "warning" | "error";
      message: string;
      recovery?: string;
    }> = [];
    const add = (
      id: string,
      level: "pass" | "warning" | "error",
      message: string,
      recovery?: string,
    ) =>
      checks.push({
        id,
        level,
        message,
        ...(recovery === undefined ? {} : { recovery }),
      });

    let identity: ChangeIdentity | undefined;
    try {
      identity = await captureChangeIdentity(process.cwd());
      add("repository", "pass", `Git repository found at ${identity.repositoryRoot}.`);
    } catch (error) {
      add(
        "repository",
        "error",
        error instanceof Error ? error.message : String(error),
        "Run this command inside a Git working tree.",
      );
    }

    if (identity !== undefined) {
      try {
        const policy = await loadRepositoryPolicy(identity.repositoryRoot);
        add("policy", "pass", `Policy is valid (${policy.policyHash}).`);
      } catch (error) {
        add(
          "policy",
          "error",
          error instanceof Error ? error.message : String(error),
          "Fix and stage .cruxcue.yml, then rerun doctor.",
        );
      }
      try {
        const hook = await inspectPreCommitHook(identity.repositoryRoot);
        add(
          "hook",
          hook.state === "installed" ? "pass" : "warning",
          `Pre-commit hook state: ${hook.state} (${hook.manager}).`,
          hook.state === "installed"
            ? undefined
            : "Run cruxcue install-hooks to install or repair it.",
        );
      } catch (error) {
        add("hook", "error", error instanceof Error ? error.message : String(error));
      }
      try {
        const hook = await inspectPrePushHook(identity.repositoryRoot);
        add(
          "push_hook",
          hook.state === "installed" ? "pass" : "warning",
          `Pre-push hook state: ${hook.state} (${hook.manager}).`,
          hook.state === "installed"
            ? undefined
            : "Run cruxcue install-hooks to install or repair it.",
        );
      } catch (error) {
        add(
          "push_hook",
          "error",
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        await loadSigningKey(identity.repositoryRoot);
        add("signing_key", "pass", "Repository signing key is readable.");
      } catch (error) {
        add(
          "signing_key",
          error instanceof SigningKeyNotFoundError ? "warning" : "error",
          error instanceof Error ? error.message : String(error),
          error instanceof SigningKeyNotFoundError
            ? "Run cruxcue init or complete a passing check to create it."
            : "Restore the key or remove invalid local receipts before reinitializing.",
        );
      }
      try {
        const snapshot = await analyzeStagedChanges(identity.repositoryRoot);
        const parserIncomplete = snapshot.risk.reasonCodes?.includes(
          "parser_incomplete",
        );
        add(
          "analyzer",
          parserIncomplete ? "warning" : "pass",
          parserIncomplete
            ? snapshot.risk.reasons.join(" ")
            : `Analyzer completed for ${snapshot.changedFiles.length} staged file(s).`,
          parserIncomplete
            ? "Universal hunk analysis remains available; fix the Java syntax for richer symbol analysis."
            : undefined,
        );
      } catch (error) {
        add(
          "analyzer",
          "error",
          error instanceof Error ? error.message : String(error),
          "Check Git state and staged-file access; no receipt will be issued while analysis fails.",
        );
      }
      try {
        try {
          await loadActiveCheck(identity.repositoryRoot);
        } catch (error) {
          if (!(error instanceof ActiveCheckNotFoundError)) throw error;
        }
        try {
          await loadCommitBypassAuthorization(identity.repositoryRoot);
        } catch (error) {
          if (!(error instanceof CommitBypassNotFoundError)) throw error;
        }
        const [events, policySkips, questionFeedback] = await Promise.all([
          listBypassAuditEvents(identity.repositoryRoot),
          listPolicySkipEvents(identity.repositoryRoot),
          listQuestionFeedbackEvents(identity.repositoryRoot),
        ]);
        add(
          "local_state",
          "pass",
          `Local records are readable (${events.length} bypass event(s), ${policySkips.length} policy skip(s), ${questionFeedback.length} question report(s)).`,
        );
      } catch (error) {
        const diagnostic = diagnoseLocalStateFailure(error);
        add(
          "local_state",
          "error",
          diagnostic.message,
          diagnostic.recovery,
        );
      }
      try {
        const gate = await checkStagedReceiptStatus(identity.repositoryRoot);
        add(
          "receipt",
          gate.state === "valid" ? "pass" : "warning",
          `Receipt state: ${gate.state}${gate.reasons.length === 0 ? "" : ` (${gate.reasons.join(", ")})`}.`,
          gate.state === "valid"
            ? undefined
            : "Complete a fresh Understanding Check for the staged change.",
        );
      } catch (error) {
        const diagnostic = diagnoseLocalStateFailure(error);
        add(
          "receipt",
          "error",
          diagnostic.message,
          diagnostic.recovery,
        );
      }
    }

    const codexStatus =
      AI_PROVIDER === "codex"
        ? await checkCodexAvailability({
            executablePath: process.env.CRUXCUE_CODEX_PATH?.trim() || "codex",
          })
        : undefined;
    const providerConfigured =
      AI_PROVIDER === "codex"
        ? codexStatus?.available === true
        : (process.env.OPENROUTER_API_KEY?.trim().length ?? 0) > 0;
    add(
      "provider",
      providerConfigured ? "pass" : "warning",
      providerConfigured
        ? `${AI_PROVIDER}/${AI_MODEL} is ready for CLI requests.`
        : AI_PROVIDER === "codex"
          ? codexStatus?.detail ?? "Codex is unavailable."
          : "OPENROUTER_API_KEY is not configured for CLI requests.",
      providerConfigured
        ? undefined
        : AI_PROVIDER === "codex"
          ? "Install Codex or run `codex login`, then retry."
          : "Set it for CLI use, or use VS Code SecretStorage through Set OpenRouter API Key.",
    );

    const result = {
      healthy: !checks.some((check) => check.level === "error"),
      checks,
    };
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      for (const check of checks) {
        const label =
          check.level === "pass" ? "PASS" : check.level.toUpperCase();
        process.stdout.write(`${label} ${check.id}: ${check.message}\n`);
        if (check.recovery !== undefined) {
          process.stdout.write(`  Recovery: ${check.recovery}\n`);
        }
      }
    }
    if (!result.healthy) process.exitCode = 1;
    return;
  }

  if (command === "profile") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const profile = await buildLearningProfile(process.cwd());
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(profile, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Learning Profile: ${profile.totalAttempts} attempt(s), ${profile.concepts.length} broad area(s)\n`,
      );
      for (const concept of profile.concepts) {
        process.stdout.write(
          `${concept.outcome.toUpperCase()} ${concept.concept} ` +
            `(${concept.evidenceLevel} evidence, ${concept.successfulAttempts} pass/${concept.failedAttempts} fail, ${concept.hintsUsed} hint)\n`,
        );
      }
    }
    return;
  }

  if (command === "history") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    let signingKey: Buffer | undefined;
    try {
      signingKey = await loadSigningKey(process.cwd());
    } catch (error) {
      if (!(error instanceof SigningKeyNotFoundError)) throw error;
    }
    let receipt: (VerificationReceipt & { signatureValid: boolean }) | null =
      null;
    try {
      const current = await loadVerificationReceipt(process.cwd());
      receipt = {
        ...current,
        signatureValid:
          signingKey !== undefined && verifyReceiptSignature(current, signingKey),
      };
    } catch (error) {
      if (!(error instanceof VerificationReceiptNotFoundError)) throw error;
    }
    const bypassEvents = (await listBypassAuditEvents(process.cwd())).map(
      (event) => ({
        ...event,
        signatureValid:
          signingKey !== undefined &&
          verifyBypassAuditEventSignature(event, signingKey),
      }),
    );
    const policySkipEvents = (await listPolicySkipEvents(process.cwd())).map(
      (event) => ({
        ...event,
        signatureValid:
          signingKey !== undefined &&
          verifyPolicySkipEventSignature(event, signingKey),
      }),
    );
    const pushBypassEvents = (await listPushBypassAuditEvents(process.cwd())).map(
      (event) => ({
        ...event,
        signatureValid:
          signingKey !== undefined &&
          verifyPushBypassAuditEventSignature(event, signingKey),
      }),
    );
    const questionFeedback = await listQuestionFeedbackEvents(process.cwd());
    const learningAttempts = await listLearningAttempts(process.cwd());
    const understandingEvidence = (
      await listUnderstandingEvidence(process.cwd())
    ).map((evidence) => ({
      ...evidence,
      signatureValid:
        signingKey !== undefined &&
        verifyUnderstandingEvidenceSignature(evidence, signingKey),
    }));
    const result = {
      receipt,
      understandingEvidence,
      bypassEvents,
      pushBypassEvents,
      policySkipEvents,
      questionFeedback,
      learningAttempts,
    };
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        receipt === null
          ? "Current receipt: none\n"
          : `Current receipt: ${receipt.createdAt} ${receipt.changeId} signature=${receipt.signatureValid ? "valid" : "invalid"}\n`,
      );
      process.stdout.write(
        `Completed Understanding Checks: ${understandingEvidence.length}\n`,
      );
      for (const evidence of understandingEvidence) {
        process.stdout.write(
          `\n${evidence.completedAt} PASS branch=${evidence.branch} risk=${evidence.riskLevel} change=${evidence.changeId} signature=${evidence.signatureValid ? "valid" : "invalid"}\n`,
        );
        for (const [index, answer] of evidence.answers.entries()) {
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
          process.stdout.write(
            `  Q${index + 1}: ${answer.question.question}\n` +
              `  A${index + 1}: ${submitted}\n` +
              `  Result: ${answer.evaluation.feedback}` +
              `${answer.answerRevealed ? " · answer was revealed" : ""}` +
              `${answer.hintLevelsUsed.length > 0 ? ` · hints ${answer.hintLevelsUsed.join(",")}` : ""}\n`,
          );
        }
      }
      if (bypassEvents.length === 0) {
        process.stdout.write("Bypass events: none\n");
      } else {
        for (const event of bypassEvents) {
          process.stdout.write(
            `${event.occurredAt} bypass ${event.outcome} ${event.authorization.authorizationId} signature=${event.signatureValid ? "valid" : "invalid"}\n`,
          );
        }
      }
      if (questionFeedback.length === 0) {
        process.stdout.write("Question reports: none\n");
      } else {
        for (const event of questionFeedback) {
          process.stdout.write(
            `${event.occurredAt} question ${event.questionId} reported ${event.reason}\n`,
          );
        }
      }
      if (policySkipEvents.length === 0) {
        process.stdout.write("Policy skip events: none\n");
      } else {
        for (const event of policySkipEvents) {
          process.stdout.write(
            `${event.occurredAt} policy-skip ${event.changeId} ${event.reasonCodes.join(",")} signature=${event.signatureValid ? "valid" : "invalid"}\n`,
          );
        }
      }
      if (pushBypassEvents.length === 0) {
        process.stdout.write("Push bypass events: none\n");
      } else {
        for (const event of pushBypassEvents) {
          process.stdout.write(
            `${event.occurredAt} push-bypass ${event.outcome} ${event.authorization.outgoingCommitSetHash} signature=${event.signatureValid ? "valid" : "invalid"}\n`,
          );
        }
      }
      process.stdout.write(`Learning attempts: ${learningAttempts.length}\n`);
    }
    return;
  }

  if (command === "export-data") {
    let output: string | undefined;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option !== "--output") throw new Error(`Unknown option: ${String(option)}`);
      if (output !== undefined) throw new Error("--output can only be provided once.");
      output = options[index + 1];
      if (output === undefined) throw new Error("--output requires a file path.");
      index += 1;
    }
    const exported = await exportLocalData(process.cwd());
    if (output === undefined) {
      process.stdout.write(`${JSON.stringify(exported, null, 2)}\n`);
    } else {
      const destination = resolve(output);
      await writePrivateFileAtomically(
        destination,
        `${JSON.stringify(exported, null, 2)}\n`,
      );
      process.stdout.write(
        `Exported ${exported.records.length} local record(s) to ${destination}. The signing key was not included.\n`,
      );
    }
    return;
  }

  if (command === "delete-data") {
    const unsupportedOptions = options.filter(
      (option) => option !== "--confirm-delete",
    );
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    if (!options.includes("--confirm-delete")) {
      throw new Error(
        "Local data deletion requires --confirm-delete. This removes receipts, checks, history, consents, bypasses, and signing material; installed hooks remain fail-closed.",
      );
    }
    const result = await deleteLocalData(process.cwd());
    process.stdout.write(
      `Deleted CruxCue local data from ${result.deletedDirectories.length} storage location(s). Run cruxcue init before the next gated commit.\n`,
    );
    return;
  }

  if (command === "bypass") {
    let reason: string | undefined;
    let acknowledged = false;
    let json = false;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === "--json") {
        json = true;
      } else if (option === "--acknowledge-unverified") {
        acknowledged = true;
      } else if (option === "--reason") {
        if (reason !== undefined) throw new Error("--reason can only be provided once.");
        reason = options[index + 1];
        if (reason === undefined) throw new Error("--reason requires a value.");
        index += 1;
      } else {
        throw new Error(`Unknown option: ${String(option)}`);
      }
    }
    if (!acknowledged) {
      throw new Error(
        "A bypass authorizes an unverified commit. Add --acknowledge-unverified to confirm that you accept this risk.",
      );
    }
    if (reason === undefined || reason.trim().length < 10) {
      throw new Error("Provide a specific bypass reason of at least 10 characters.");
    }

    const snapshot = await analyzeStagedChanges(process.cwd());
    if (snapshot.changedFiles.length === 0) {
      throw new Error("A bypass requires at least one staged change.");
    }
    let alreadyVerified = false;
    try {
      alreadyVerified =
        (await checkStagedReceiptStatus(snapshot.identity.repositoryRoot))
          .state === "valid";
    } catch {
      // A corrupt receipt cannot unlock a commit and should not prevent an
      // explicitly acknowledged, separately signed bypass.
    }
    if (alreadyVerified) {
      throw new Error(
        "The staged change already has a valid receipt; a bypass is neither needed nor recorded.",
      );
    }
    const signingKey = await loadOrCreateSigningKey(
      snapshot.identity.repositoryRoot,
    );
    const repositoryPolicy = await loadRepositoryPolicy(
      snapshot.identity.repositoryRoot,
    );
    const authorization = createCommitBypassAuthorization(
      snapshot.identity,
      signingKey,
      {
        riskLevel: snapshot.risk.level,
        reason,
        policy: repositoryPolicy.enforcement,
      },
    );
    const supersededEvent = await replaceCommitBypassAuthorization(
      snapshot.identity.repositoryRoot,
      authorization,
      signingKey,
    );
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ authorization, supersededEvent: supersededEvent ?? null }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(
        `ONE-USE BYPASS ARMED\n` +
          `Change ID: ${authorization.changeId}\n` +
          `Risk: ${authorization.riskLevel}\n` +
          `Expires: ${authorization.expiresAt}\n` +
          `Reason: ${authorization.reason}\n` +
          "It will be consumed by the next matching commit attempt and is not a verification receipt.\n",
      );
    }
    return;
  }

  if (command === "bypass-push") {
    let reason: string | undefined;
    let acknowledged = false;
    let json = false;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === "--json") {
        json = true;
      } else if (option === "--acknowledge-unverified") {
        acknowledged = true;
      } else if (option === "--reason") {
        if (reason !== undefined) throw new Error("--reason can only be provided once.");
        reason = options[index + 1];
        if (reason === undefined) throw new Error("--reason requires a value.");
        index += 1;
      } else {
        throw new Error(`Unknown option: ${String(option)}`);
      }
    }
    if (!acknowledged) {
      throw new Error(
        "A push bypass requires --acknowledge-unverified so it cannot be confused with a pass.",
      );
    }
    if (reason === undefined || reason.trim().length < 10) {
      throw new Error("A push bypass reason must contain at least 10 characters.");
    }
    const snapshot = await loadPendingPush(process.cwd());
    const [signingKey, repositoryPolicy] = await Promise.all([
      loadOrCreateSigningKey(process.cwd()),
      loadRepositoryPolicy(process.cwd()),
    ]);
    const authorization = createPushBypassAuthorization(snapshot, signingKey, {
      reason,
      riskLevel: "high",
      policy: repositoryPolicy.enforcement,
    });
    const supersededEvent = await replacePushBypassAuthorization(
      process.cwd(),
      authorization,
      signingKey,
    );
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ authorization, snapshot, supersededEvent: supersededEvent ?? null }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(
        `ONE-USE PUSH BYPASS ARMED\n` +
          `Outgoing set: ${authorization.outgoingCommitSetHash}\n` +
          `Expires: ${authorization.expiresAt}\n` +
          "It will be consumed only by the next push with this exact outgoing commit set.\n",
      );
    }
    return;
  }

  if (command === "prepare-reverify") {
    const json = options.includes("--json");
    const positional = options.filter((option) => option !== "--json");
    if (positional.length !== 1) {
      throw new Error("Usage: cruxcue prepare-reverify <commit> [--json]");
    }
    const prepared = await prepareCommitReverification(
      process.cwd(),
      positional[0]!,
    );
    if (json) {
      process.stdout.write(`${JSON.stringify(prepared, null, 2)}\n`);
    } else {
      process.stdout.write(
        `Prepared exact commit tree: ${prepared.worktreePath}\n` +
          `1. Open that folder in a new VS Code window.\n` +
          "2. Complete CruxCue and issue the receipt.\n" +
          "3. Retry the original push; no commit rewrite is needed.\n" +
          `4. Clean up with: cruxcue cleanup-reverify ${prepared.worktreePath} --confirm-remove\n`,
      );
    }
    return;
  }

  if (command === "cleanup-reverify") {
    if (!options.includes("--confirm-remove")) {
      throw new Error(
        "Usage: cruxcue cleanup-reverify <path> --confirm-remove",
      );
    }
    const positional = options.filter((option) => option !== "--confirm-remove");
    if (positional.length !== 1) {
      throw new Error(
        "Usage: cruxcue cleanup-reverify <path> --confirm-remove",
      );
    }
    await removeCommitReverificationWorktree(process.cwd(), positional[0]!);
    process.stdout.write(`Removed prepared re-verification worktree: ${positional[0]}\n`);
    return;
  }

  if (command === "summarize-push") {
    const values: Partial<
      Record<"intent" | "runtimeBehavior" | "failureRisk" | "rollback" | "validation", string>
    > = {};
    const optionFields = new Map([
      ["--intent", "intent"],
      ["--runtime", "runtimeBehavior"],
      ["--failure", "failureRisk"],
      ["--rollback", "rollback"],
      ["--validation", "validation"],
    ] as const);
    let json = false;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === "--json") {
        json = true;
        continue;
      }
      const field = optionFields.get(option as "--intent");
      if (field === undefined) throw new Error(`Unknown option: ${String(option)}`);
      if (values[field] !== undefined) throw new Error(`${option} can only be provided once.`);
      const candidate = options[index + 1];
      if (candidate === undefined) throw new Error(`${option} requires a value.`);
      values[field] = candidate;
      index += 1;
    }
    const requiredFields = [...optionFields.values()];
    const missing = requiredFields.filter(
      (field) => (values[field]?.trim().length ?? 0) < 10,
    );
    if (missing.length > 0) {
      throw new Error(
        `Each synthesis section must contain at least 10 characters. Missing/short: ${missing.join(", ")}.`,
      );
    }
    const snapshot = await loadPendingPush(process.cwd());
    const [key, policy] = await Promise.all([
      loadOrCreateSigningKey(process.cwd()),
      loadRepositoryPolicy(process.cwd()),
    ]);
    const synthesis = createBranchSynthesis(
      snapshot,
      policy.enforcement,
      key,
      values as {
        intent: string;
        runtimeBehavior: string;
        failureRisk: string;
        rollback: string;
        validation: string;
      },
    );
    await saveBranchSynthesis(process.cwd(), synthesis);
    process.stdout.write(
      json
        ? `${JSON.stringify(synthesis, null, 2)}\n`
        : `Branch synthesis signed for ${synthesis.outgoingCommitSetHash}. Retry the exact push.\n`,
    );
    return;
  }

  if (command === "commit-gate") {
    const unsupportedOptions = options.filter((option) => option !== "--json");
    if (unsupportedOptions.length > 0) {
      throw new Error(`Unknown option: ${String(unsupportedOptions[0])}`);
    }
    const decision = await evaluateCommitGate(process.cwd());
    if (options.includes("--json")) {
      process.stdout.write(`${JSON.stringify(decision, null, 2)}\n`);
    } else if (decision.allowed && decision.via === "receipt") {
      process.stdout.write(
        `VALID: receipt matches staged change ${decision.identity.changeId}\n`,
      );
    } else if (decision.allowed && decision.via === "policy_skip") {
      process.stdout.write(
        `SKIPPED BY POLICY: ${decision.event.reasons.join("; ")}\n` +
          "A signed local PolicySkipEvent was recorded; no verification receipt was created.\n",
      );
    } else if (decision.allowed) {
      process.stdout.write(
        `BYPASS CONSUMED: ${decision.authorization.authorizationId}\n` +
          "The reason was retained in the local signed audit event.\n",
      );
    } else {
      process.stderr.write(`BLOCKED: ${decision.reasons.join(", ")}\n`);
    }
    if (!decision.allowed) process.exitCode = 1;
    return;
  }

  if (command === undefined || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

void main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof GitCommandError) {
    process.stderr.write(
      "CruxCue could not inspect this Git repository.\n" +
        `${error.stderr.trim() || error.message}\n`,
    );
  } else {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`CruxCue failed: ${message}\n`);
  }
  process.exitCode = 1;
});
