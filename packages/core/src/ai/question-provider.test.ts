import { fixtureThesis, passingCritique } from "./quality-test-fixtures";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeStagedChanges } from "../analyzer/staged-analysis";
import type {
  ActiveCheckSession,
  FreeTextQuestion,
  SelectionQuestion,
} from "../domain/schemas";
import { buildQuestionContextPackage } from "./context-package";
import {
  generateUnderstandingQuestion,
  generateUnderstandingQuestionSet as generateQuestionSet,
  applyQuestionRephrase,
  ensureQuestionSetMeetsBlockingTarget,
  rephraseUnderstandingQuestion,
  restoreOriginalQuestionWording,
  validateGroundedQuestion,
  type QuestionProvider,
} from "./question-provider";

// These tests isolate generation; planner ranking and semantic rejection have separate tests.
const generateUnderstandingQuestionSet: typeof generateQuestionSet = (context, provider, thesis, count, plan) =>
  generateQuestionSet(context, { ...provider, critiqueQuestions: async (_context, _plan, questions) => passingCritique(questions) }, thesis ?? fixtureThesis(context), count, plan);

const temporaryRepositories: string[] = [];

function git(repository: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", LC_ALL: "C" },
  });
}

async function stagedFixture(): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "cruxcue-question-"));
  temporaryRepositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  await cp(resolve("fixtures/spring-boot-sample"), repository, {
    recursive: true,
  });
  git(repository, ["add", "."]);
  git(repository, [
    "-c",
    "user.name=CruxCue",
    "-c",
    "user.email=dev@cruxcue.local",
    "commit",
    "-qm",
    "baseline",
  ]);
  git(repository, ["apply", "scenarios/add-user-cache.patch"]);
  git(repository, [
    "add",
    "src/main/java/dev/cruxcue/sample/user/UserService.java",
  ]);
  return repository;
}

async function stagedPythonFixture(): Promise<string> {
  const repository = await mkdtemp(join(tmpdir(), "cruxcue-python-question-"));
  temporaryRepositories.push(repository);
  git(repository, ["init", "-q", "--initial-branch=main"]);
  await cp(resolve("fixtures/python-sample"), repository, { recursive: true });
  git(repository, ["add", "."]);
  git(repository, [
    "-c",
    "user.name=CruxCue",
    "-c",
    "user.email=dev@cruxcue.local",
    "commit",
    "-qm",
    "baseline",
  ]);
  git(repository, ["apply", "scenarios/add-bulk-discount.patch"]);
  git(repository, ["add", "cruxcue_sample/pricing.py"]);
  return repository;
}

afterEach(async () => {
  await Promise.all(
    temporaryRepositories.splice(0).map(async (repository) => {
      await rm(repository, { recursive: true, force: true });
    }),
  );
});

describe("Understanding Check context and provider boundary", () => {
  it("rejects an invalid rephrase while keeping the original question", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    let providerCalls = 0;
    const original: FreeTextQuestion = {
      id: "question-invalid-rephrase",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "intent",
      question: "What should behave differently after this change?",
      evidence: [
        {
          file: changed.file,
          ...(changed.symbol === undefined ? {} : { symbol: changed.symbol }),
          lineStart: changed.lineStart,
          lineEnd: changed.lineEnd,
          contentHash: changed.contentHash,
        },
      ],
      requiredConcepts: ["qualifying purchases receive the bulk discount"],
      confidence: 0.9,
    };

    await expect(rephraseUnderstandingQuestion(
      context,
      original,
      {
        id: "fake",
        model: "test-model",
        async rephraseQuestion() {
          providerCalls += 1;
          return "When the customer purchases enough qualifying items, what exact behavior should change in the calculated total, and how should every downstream caller represent that updated amount?";
        },
      },
    )).rejects.toThrow("plain question");
    expect(providerCalls).toBe(1);
  });

  it("rephrases only wording while preserving the rubric, evidence, draft, and progress", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const original: FreeTextQuestion = {
      id: "question-1",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "intent",
      question: "What should behave differently after this change?",
      evidence: [
        {
          file: changed.file,
          ...(changed.symbol === undefined ? {} : { symbol: changed.symbol }),
          lineStart: changed.lineStart,
          lineEnd: changed.lineEnd,
          contentHash: changed.contentHash,
        },
      ],
      requiredConcepts: ["qualifying purchases receive the bulk discount"],
      confidence: 0.9,
    };
    const rephrased = await rephraseUnderstandingQuestion(
      context,
      original,
      {
        id: "fake",
        model: "test-model",
        async rephraseQuestion() {
          return "What result should customers notice after this pricing change?";
        },
      },
    );
    expect(rephrased).toEqual({
      ...original,
      question: "What result should customers notice after this pricing change?",
    });

    const session: ActiveCheckSession = {
      version: 1,
      identity: snapshot.identity,
      context,
      question: original,
      questions: [original],
      questionSetId: "f505d5b0-d606-4c87-a8d5-8330f0481d03",
      createdAt: "2026-08-26T12:00:00.000Z",
      drafts: [
        {
          questionId: original.id,
          type: "free_text",
          answer: "Customers should receive the discount.",
          updatedAt: "2026-08-26T12:01:00.000Z",
        },
      ],
    };
    const updated = applyQuestionRephrase(
      session,
      rephrased,
      "2026-08-26T12:02:00.000Z",
    );
    expect(updated.question.question).toBe(rephrased.question);
    expect(updated.drafts).toEqual(session.drafts);
    expect(updated.questionRephrases).toEqual([
      {
        questionId: original.id,
        originalQuestion: original.question,
        currentQuestion: rephrased.question,
        count: 1,
        updatedAt: "2026-08-26T12:02:00.000Z",
      },
    ]);
    expect(() =>
      applyQuestionRephrase(updated, {
        ...rephrased,
        requiredConcepts: ["a different and easier concept"],
      }),
    ).toThrow("may change only the wording");

    const secondWording = {
      ...rephrased,
      question: "What customer-facing pricing outcome is introduced here?",
    };
    const twice = applyQuestionRephrase(
      updated,
      secondWording,
      "2026-08-26T12:02:30.000Z",
    );
    expect(twice.questionRephrases?.[0]).toMatchObject({ count: 2 });
    expect(() =>
      applyQuestionRephrase(twice, {
        ...secondWording,
        question: "What changes for a qualifying customer's total?",
      }),
    ).toThrow("already been rephrased 2 times");

    const restored = restoreOriginalQuestionWording(
      twice,
      "2026-08-26T12:03:00.000Z",
    );
    expect(restored.question.question).toBe(original.question);
    expect(restored.questionRephrases?.[0]).toMatchObject({ count: 2 });
  });

  it("packages Python hunk evidence and generates a universal grounded question", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets.find(
      (snippet) => snippet.kind === "changed_region",
    );
    expect(changed).toMatchObject({
      file: "cruxcue_sample/pricing.py",
      symbol: "calculate_total",
    });
    expect(context.snippets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "relevant_test",
          file: "tests/test_pricing.py",
        }),
      ]),
    );

    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        if (changed === undefined || guidance === undefined) {
          throw new Error("Expected changed Python evidence and guidance.");
        }
        return {
          id: `python-question-${guidance.ordinal}`,
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: guidance.knowledgeArea,
          question: guidance.ordinal === 1 ? "How does the bulk threshold change the calculated total?" : "Which test checks the bulk discount threshold?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["ten or more items receive a ten percent discount"],
          confidence: 0.95,
        };
      },
    };

    await expect(generateUnderstandingQuestionSet(context, provider, undefined, 2)).resolves.toMatchObject([
      {
        id: "python-question-1",
        knowledgeArea: "intent",
        blocking: true,
      },
      {
        type: "free_text",
        knowledgeArea: "validation",
        blocking: true,
      },
    ]);
  });

  it("generates risk-based coverage without duplicate questions", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        if (guidance === undefined) throw new Error("Expected guidance.");
        return {
          id: `question-${guidance.ordinal}`,
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: guidance.knowledgeArea,
          question:
            guidance.knowledgeArea === "runtime_behavior"
              ? "Does updateUser's same-class call to getUser cross Spring's cache proxy?"
              : `Question ${guidance.ordinal} about ${guidance.knowledgeArea}?`,
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts:
            guidance.knowledgeArea === "runtime_behavior"
              ? ["same-class self-invocation may bypass proxy interception"]
              : [`concept-${guidance.ordinal}`],
          confidence: 0.9,
        };
      },
    };

    await expect(generateUnderstandingQuestionSet(context, provider, undefined, 2)).resolves.toMatchObject([
      { knowledgeArea: "intent", blocking: true },
      { type: "free_text", knowledgeArea: "validation", blocking: true },
    ]);
  });

  it("packages only grounded source and accepts a grounded fake-provider question", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets.find(
      (snippet) => snippet.kind === "changed_symbol",
    );
    expect(changed).toBeDefined();
    expect(context.snippets.map((snippet) => snippet.kind)).toEqual([
      "changed_symbol",
      "changed_region",
      "caller",
      "caller",
      "relevant_test",
      "related_source",
      "related_source",
    ]);
    expect(context.approximateBytes).toBe(
      Buffer.byteLength(JSON.stringify(context), "utf8"),
    );

    const question: FreeTextQuestion = {
      id: "question-1",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior",
      question: "Does updateUser's same-class call to getUser cross Spring's cache proxy?",
      evidence: [
        {
          file: changed!.file,
          symbol: changed!.symbol,
          lineStart: changed!.lineStart,
          lineEnd: changed!.lineEnd,
          contentHash: changed!.contentHash,
        },
      ],
      requiredConcepts: ["same-class self-invocation may bypass proxy interception"],
      confidence: 0.9,
    };
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion() {
        return question;
      },
    };

    await expect(
      generateUnderstandingQuestion(context, provider),
    ).resolves.toEqual(question);
  });

  it("rejects a long or compound generated question", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;

    expect(() =>
      validateGroundedQuestion(
        {
          id: "question-compound",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "failure_risk",
          question:
            "What runtime failure can happen when this path executes, and why would the current test suite fail to detect the same production behavior?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["runtime failure", "validation gap"],
        },
        context,
      ),
    ).toThrow("one plain question");

    expect(() =>
      validateGroundedQuestion(
        {
          id: "question-too-many-concepts",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "failure_risk",
          question: "What could fail at runtime?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["failure", "trigger", "recovery"],
        },
        context,
      ),
    ).toThrow("one short source concept");

    expect(() =>
      validateGroundedQuestion(
        {
          id: "question-with-metadata",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "failure_risk",
          question: "What fails in src/UserService.java lines 15–19?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["runtime failure"],
        },
        context,
      ),
    ).toThrow("one plain question");
  });

  it("rejects analyzer-heavy questions instead of substituting a generic concept", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const analyzerQuestion = {
      id: "question-analyzer-language",
      type: "free_text" as const,
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior" as const,
      question:
        "List confirmed runtime behaviors evidenced, separating them from the unresolved assumption that universal hunk analysis captured staged evidence without resolving callers, deps, side-effects.",
      evidence: [
        {
          file: changed.file,
          ...(changed.symbol === undefined ? {} : { symbol: changed.symbol }),
          lineStart: changed.lineStart,
          lineEnd: changed.lineEnd,
          contentHash: changed.contentHash,
        },
      ],
      requiredConcepts: [
        "separate confirmed runtime behavior from the unresolved universal hunk analysis assumption",
      ],
      confidence: 0.9,
    };

    expect(() => validateGroundedQuestion(analyzerQuestion, context)).toThrow(
      "one plain question",
    );
    await expect(
      generateUnderstandingQuestion(context, {
        id: "fake",
        model: "test-model",
        async generateQuestion() {
          return analyzerQuestion;
        },
      }),
    ).rejects.toThrow("plain question");
  });

  it("rejects unfocused provider wording without changing its meaning locally", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets.find(
      (snippet) => snippet.kind === "changed_region",
    )!;
    let remoteCalls = 0;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion() {
        remoteCalls += 1;
        return {
          id: "python-question-too-long",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "runtime_behavior",
          question:
            "When calculate_total processes a qualifying purchase, what exact runtime path applies the discount, and how does that path change the returned amount for the caller?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: [
            "qualifying purchases receive the staged bulk discount",
          ],
          confidence: 0.95,
        };
      },
    };

    await expect(generateUnderstandingQuestion(context, provider)).rejects.toThrow();
    expect(remoteCalls).toBe(1);
  });

  it("rejects identical wording for two different planned topics", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const originalContext = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const context = {
      ...originalContext,
      snippets: originalContext.snippets.filter(
        (snippet) => snippet.kind !== "relevant_test",
      ),
    };
    const changed = context.snippets[0]!;
    let remoteCalls = 0;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        remoteCalls += 1;
        return {
          id: `question-${guidance?.ordinal ?? 1}`,
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: guidance?.knowledgeArea ?? "runtime_behavior",
          question:
            "Does this same-class call cross Spring's cache proxy at runtime?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["same-class self-invocation may bypass proxy interception"],
          confidence: 0.9,
        };
      },
    };

    await expect(generateUnderstandingQuestionSet(context, provider, undefined, 2)).rejects.toThrow("Duplicate questions");
    expect(remoteCalls).toBe(4);
  });

  it("keeps separate medium-risk ownership areas open-ended", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const originalContext = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const context = {
      ...originalContext,
      risk: {
        ...originalContext.risk,
        reasonCodes: ["cache_behavior", "repository_operation"] as const,
      },
    };
    const changed = context.snippets[0]!;
    let remoteCalls = 0;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        remoteCalls += 1;
        return {
          id: `question-two-risks-${remoteCalls}`,
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: guidance?.knowledgeArea ?? "runtime_behavior",
          question: guidance?.ordinal === 1 ? "Does this same-class call cross Spring's cache proxy at runtime?" : "Which test exercises cache behavior through the public service?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["same-class self-invocation may bypass proxy interception"],
          confidence: 0.9,
        };
      },
    };

    const questions = await generateUnderstandingQuestionSet(
      context,
      provider,
      undefined,
      2,
    );

    expect(remoteCalls).toBe(2);
    expect(questions).toHaveLength(2);
    expect(questions[1]).toMatchObject({
      type: "free_text",
      knowledgeArea: "validation",
    });
  });

  it("does not fill missing required coverage with a selection question", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const originalContext = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = originalContext.snippets.find(
      (snippet) => snippet.kind === "changed_region",
    )!;
    const context = {
      ...originalContext,
      changeMap: {
        ...originalContext.changeMap!,
        entryPoints: Array.from(
          { length: 30 },
          (_unused, index) => `module.entry_${index + 1}`,
        ),
      },
    };
    const firstQuestion: FreeTextQuestion = {
      id: "crowded-context-question",
      type: "free_text",
      blocking: true,
      critical: false,
      knowledgeArea: "runtime_behavior",
      question: "What happens when the changed code runs?",
      evidence: [
        {
          file: changed.file,
          symbol: changed.symbol,
          lineStart: changed.lineStart,
          lineEnd: changed.lineEnd,
          contentHash: changed.contentHash,
        },
      ],
      requiredConcepts: ["the changed runtime behavior"],
      confidence: 0.9,
    };

    expect(() =>
      ensureQuestionSetMeetsBlockingTarget(context, [firstQuestion], 2),
    ).toThrow("contains 1 blocking question");
  });

  it("rejects legacy selection questions from a generated check", async () => {
    const repository = await stagedPythonFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const legacyQuestion: SelectionQuestion = {
      id: "legacy-selection",
      type: "selection",
      interaction: "affected_component_selection",
      blocking: true,
      critical: false,
      knowledgeArea: "dependencies_side_effects",
      question: "Which component changes?",
      evidence: [
        {
          file: changed.file,
          ...(changed.symbol === undefined ? {} : { symbol: changed.symbol }),
          lineStart: changed.lineStart,
          lineEnd: changed.lineEnd,
          contentHash: changed.contentHash,
        },
      ],
      requiredConcepts: ["identify the affected component"],
      options: [{ id: "component", label: "Changed component" }],
      correctOptionIds: ["component"],
      multiple: false,
    };

    expect(() =>
      ensureQuestionSetMeetsBlockingTarget(context, [legacyQuestion], 1),
    ).toThrow("only open-ended questions");
  });

  it("rejects a cache-runtime premise that ignores self-invocation uncertainty", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;

    expect(() =>
      validateGroundedQuestion(
        {
          id: "question-misleading-cache",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "runtime_behavior",
          question: "What stale data does the cached getUser result return after updateUser saves?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["stale cache entry"],
        },
        context,
      ),
    ).toThrow("Spring proxy interception");
  });

  it("rejects provider evidence that is not in the captured package", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion() {
        return {
          id: "question-2",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "failure_risk",
          question: "What could fail?",
          evidence: [
            {
              file: "not-in-context.java",
              lineStart: 1,
              lineEnd: 1,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["failure mode"],
        };
      },
    };

    await expect(
      generateUnderstandingQuestion(context, provider),
    ).rejects.toThrow("outside the captured context");
  });

  it("rejects a non-blocking provider question", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion() {
        return {
          id: "question-non-blocking",
          type: "free_text",
          blocking: false,
          critical: false,
          knowledgeArea: "runtime_behavior",
          question: "What changes at runtime?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["runtime behavior"],
        };
      },
    };

    await expect(
      generateUnderstandingQuestion(context, provider),
    ).rejects.toThrow("must be blocking");
  });

  it("downgrades a grounded low-confidence candidate to coaching-only", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion() {
        return {
          id: "question-low-confidence",
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: "failure_risk",
          question: "What could happen?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["supported risk"],
          confidence: 0.4,
        } as const;
      },
    };

    await expect(generateUnderstandingQuestion(context, provider)).rejects.toThrow("No generic fallback");
  });

  it("rejects low-confidence output instead of adding local required coverage", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        return {
          id: `question-${guidance?.ordinal ?? 1}`,
          type: "free_text",
          blocking: true,
          critical: true,
          knowledgeArea: guidance?.knowledgeArea ?? "runtime_behavior",
          question:
            "Does same-class self-invocation bypass Spring proxy interception here?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: ["same-class self-invocation may bypass proxy interception"],
          confidence:
            guidance?.knowledgeArea === "intent" ? 0.4 : 0.9,
        } as const;
      },
    };

    await expect(generateUnderstandingQuestionSet(context, provider, undefined, 2)).rejects.toThrow("No review was saved");
  });

  it("rejects high-risk low-confidence output without fabricated blocking questions", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const originalContext = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const context = {
      ...originalContext,
      risk: {
        level: "high" as const,
        reasons: ["Authentication behavior changed."],
      },
    };
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        const area = guidance?.knowledgeArea ?? "intent";
        return {
          id: `uncertain-${guidance?.ordinal ?? 1}`,
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: area,
          question:
            area === "runtime_behavior"
              ? "Does this same-class call cross Spring's proxy at runtime?"
              : "What should the developer explain about this changed behavior?",
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts:
            area === "runtime_behavior"
              ? ["same-class self-invocation may bypass proxy interception"]
              : [`uncertain ${area}`],
          confidence: 0.2,
        } as const;
      },
    };

    await expect(generateUnderstandingQuestionSet(context, provider, undefined, 3)).rejects.toThrow("No review was saved");
  });

  it("reports uncertainty instead of substituting an ownership question", async () => {
    const repository = await stagedFixture();
    const snapshot = await analyzeStagedChanges(repository);
    const context = await buildQuestionContextPackage(snapshot, {
      provider: "fake",
      model: "test-model",
    });
    const changed = context.snippets[0]!;
    const provider: QuestionProvider = {
      id: "fake",
      model: "test-model",
      async generateQuestion(_context, guidance) {
        const area = guidance?.knowledgeArea ?? "intent";
        return {
          id: `fallback-${guidance?.ordinal ?? 1}`,
          type: "free_text",
          blocking: true,
          critical: false,
          knowledgeArea: area,
          question:
            area === "runtime_behavior"
              ? "Does same-class self-invocation bypass Spring proxy interception here?"
              : area === "intent"
                ? "What concrete behavior does this selected code change?"
                : `What should the developer explain about ${area.replaceAll("_", " ")}?`,
          evidence: [
            {
              file: changed.file,
              symbol: changed.symbol,
              lineStart: changed.lineStart,
              lineEnd: changed.lineEnd,
              contentHash: changed.contentHash,
            },
          ],
          requiredConcepts: [`ownership of ${area}`],
          confidence: 0.4,
        };
      },
    };

    await expect(generateUnderstandingQuestionSet(context, provider, undefined, 1)).rejects.toThrow("No review was saved");
  });
});
