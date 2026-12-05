import type { QuestionSetCritique } from "./question-quality";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type OpenAI from "openai";

import type {
  AnswerEvaluation,
  ChangeThesis,
  FreeTextQuestion,
  QuestionContextPackage,
  ReviewPlan,
} from "../domain/schemas";
import type { AnswerEvaluator } from "./answer-evaluator";
import type { ChangeThesisProvider } from "./change-thesis";
import {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  OpenRouterProviderError,
  OpenRouterQuestionProvider,
} from "./openrouter-question-provider";
import type { QuestionExplainer } from "./question-explanation";
import type {
  QuestionGenerationGuidance,
  QuestionProvider,
  QuestionRephraser,
} from "./question-provider";

export const DEFAULT_CODEX_MODEL = "default";
export const DEFAULT_CODEX_EXECUTABLE = "codex";

export type CodexProviderErrorCode =
  | "timeout"
  | "cancelled"
  | "authentication"
  | "unavailable"
  | "malformed_response"
  | "request_failed";

export class CodexProviderError extends Error {
  constructor(
    readonly code: CodexProviderErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CodexProviderError";
  }
}

export interface CodexStructuredRequest {
  readonly system: string;
  readonly payload: string;
  readonly jsonSchema: unknown;
  readonly signal?: AbortSignal;
}

export interface CodexRunner {
  run(request: CodexStructuredRequest): Promise<unknown>;
}

export interface CodexQuestionProviderOptions {
  readonly executablePath?: string;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly runner?: CodexRunner;
}

interface ProcessResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function buildCodexExecArguments(
  schemaPath: string,
  outputPath: string,
  model: string,
): string[] {
  const args = [
    "--ask-for-approval",
    "never",
    "exec",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "--output-schema",
    schemaPath,
    "--output-last-message",
    outputPath,
  ];
  if (model !== DEFAULT_CODEX_MODEL) args.push("--model", model);
  args.push("-");
  return args;
}

function runProcess(
  executablePath: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly input?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(executablePath, [...args], {
      cwd: options.cwd,
      env: process.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const appendLimited = (current: string, chunk: Buffer): string =>
      `${current}${chunk.toString("utf8")}`.slice(-16_384);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = appendLimited(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = appendLimited(stderr, chunk);
    });
    const cancel = () => child.kill("SIGTERM");
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted === true) cancel();
    child.once("error", (error) => {
      options.signal?.removeEventListener("abort", cancel);
      reject(error);
    });
    child.once("close", (code) => {
      options.signal?.removeEventListener("abort", cancel);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(options.input ?? "");
  });
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function codexFailure(error: unknown): CodexProviderError {
  if (error instanceof CodexProviderError) return error;
  if (error instanceof OpenRouterProviderError) {
    const code =
      error.code === "quota_or_rate_limit" ? "request_failed" : error.code;
    return new CodexProviderError(
      code,
      error.message.replaceAll("OpenRouter", "Codex"),
      { cause: error },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/ENOENT|not found/i.test(message)) {
    return new CodexProviderError(
      "unavailable",
      "Codex was not found. Install Codex or configure its executable path.",
      { cause: error },
    );
  }
  return new CodexProviderError("request_failed", message, { cause: error });
}

class LocalCodexRunner implements CodexRunner {
  constructor(
    readonly executablePath: string,
    readonly model: string,
  ) {}

  async run(request: CodexStructuredRequest): Promise<unknown> {
    if (isAborted(request.signal)) {
      throw new CodexProviderError("cancelled", "The CruxCue request was cancelled.");
    }
    const directory = await mkdtemp(join(tmpdir(), "cruxcue-codex-"));
    const schemaPath = join(directory, "response.schema.json");
    const outputPath = join(directory, "response.json");
    try {
      await writeFile(schemaPath, JSON.stringify(request.jsonSchema), {
        encoding: "utf8",
        mode: 0o600,
      });
      const args = buildCodexExecArguments(
        schemaPath,
        outputPath,
        this.model,
      );
      const prompt =
        `${request.system}\n\n` +
        "Return only the JSON object required by the supplied output schema.\n\n" +
        `CruxCue payload:\n${request.payload}`;
      const result = await runProcess(this.executablePath, args, {
        cwd: directory,
        input: prompt,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      if (isAborted(request.signal)) {
        throw new CodexProviderError(
          "cancelled",
          "The CruxCue request was cancelled. No result was saved.",
        );
      }
      if (result.code !== 0) {
        const detail = result.stderr.trim() || result.stdout.trim();
        const authentication = /login|sign in|authentication|unauthorized/i.test(detail);
        throw new CodexProviderError(
          authentication ? "authentication" : "request_failed",
          authentication
            ? "Codex is not signed in. Run `codex login`, then retry."
            : `Codex failed to generate a response${detail === "" ? "." : `: ${detail}`}`,
        );
      }
      const content = await readFile(outputPath, "utf8");
      try {
        return JSON.parse(content);
      } catch (error) {
        throw new CodexProviderError(
          "malformed_response",
          "Codex returned invalid structured output. Nothing was saved; retry the request.",
          { cause: error },
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function schemaFromRequest(request: unknown): unknown {
  if (typeof request !== "object" || request === null || !("response_format" in request)) {
    throw new CodexProviderError(
      "request_failed",
      "CruxCue did not provide Codex with a structured output schema.",
    );
  }
  const format = request.response_format;
  if (typeof format !== "object" || format === null || !("json_schema" in format)) {
    throw new CodexProviderError(
      "request_failed",
      "CruxCue did not provide Codex with a JSON output schema.",
    );
  }
  const definition = format.json_schema;
  if (typeof definition !== "object" || definition === null || !("schema" in definition)) {
    throw new CodexProviderError(
      "request_failed",
      "CruxCue provided Codex with an invalid JSON output schema.",
    );
  }
  return definition.schema;
}

function messagesFromRequest(request: unknown): { system: string; payload: string } {
  if (typeof request !== "object" || request === null || !("messages" in request)) {
    throw new CodexProviderError("request_failed", "CruxCue provided no Codex prompt.");
  }
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const content = (role: string): string => {
    const message = messages.find(
      (candidate) =>
        typeof candidate === "object" &&
        candidate !== null &&
        "role" in candidate &&
        candidate.role === role,
    );
    return typeof message === "object" &&
      message !== null &&
      "content" in message &&
      typeof message.content === "string"
      ? message.content
      : "";
  };
  return { system: content("system"), payload: content("user") };
}

function compatibleClient(runner: CodexRunner): OpenAI {
  return {
    chat: {
      completions: {
        create: async (request: unknown, options?: { signal?: AbortSignal }) => {
          const messages = messagesFromRequest(request);
          const result = await runner.run({
            ...messages,
            jsonSchema: schemaFromRequest(request),
            ...(options?.signal === undefined ? {} : { signal: options.signal }),
          });
          return {
            choices: [{ message: { content: JSON.stringify(result) } }],
          };
        },
      },
    },
  } as unknown as OpenAI;
}

export async function checkCodexAvailability(options: {
  readonly executablePath?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
} = {}): Promise<{ readonly available: boolean; readonly detail: string }> {
  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  if (options.signal?.aborted === true) cancel();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 10_000);
  try {
    const result = await runProcess(
      options.executablePath ?? DEFAULT_CODEX_EXECUTABLE,
      ["login", "status"],
      { signal: controller.signal },
    );
    if (timedOut) {
      return { available: false, detail: "Codex login status timed out." };
    }
    const detail = result.stdout.trim() || result.stderr.trim();
    return {
      available: result.code === 0,
      detail:
        result.code === 0
          ? detail || "Codex is installed and signed in."
          : detail || "Codex is installed but not signed in.",
    };
  } catch (error) {
    return { available: false, detail: codexFailure(error).message };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

export class CodexQuestionProvider
  implements
    QuestionProvider,
    QuestionRephraser,
    QuestionExplainer,
    AnswerEvaluator,
    ChangeThesisProvider
{
  readonly id = "codex";
  readonly model: string;
  readonly #delegate: OpenRouterQuestionProvider;

  constructor(options: CodexQuestionProviderOptions = {}) {
    this.model = options.model?.trim() || DEFAULT_CODEX_MODEL;
    const runner =
      options.runner ??
      new LocalCodexRunner(
        options.executablePath?.trim() || DEFAULT_CODEX_EXECUTABLE,
        this.model,
      );
    this.#delegate = new OpenRouterQuestionProvider({
      apiKey: "local-codex-session",
      model: this.model,
      timeoutMs: options.timeoutMs ?? DEFAULT_PROVIDER_TIMEOUT_MS,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      client: compatibleClient(runner),
    });
  }

  async #call<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw codexFailure(error);
    }
  }

  async critiqueQuestions(context: QuestionContextPackage, plan: ReviewPlan, questions: readonly FreeTextQuestion[]): Promise<QuestionSetCritique> {
    return await this.#call(() => this.#delegate.critiqueQuestions(context, plan, questions));
  }

  async generateQuestion(
    context: QuestionContextPackage,
    guidance?: QuestionGenerationGuidance,
  ): Promise<FreeTextQuestion> {
    return await this.#call(() => this.#delegate.generateQuestion(context, guidance));
  }

  async generateQuestions(context: QuestionContextPackage, guidance: readonly QuestionGenerationGuidance[]): Promise<readonly FreeTextQuestion[]> {
    return await this.#call(() => this.#delegate.generateQuestions(context, guidance));
  }

  async rephraseQuestion(
    context: QuestionContextPackage,
    question: FreeTextQuestion,
  ): Promise<string> {
    return await this.#call(() => this.#delegate.rephraseQuestion(context, question));
  }

  async explainQuestion(
    context: QuestionContextPackage,
    question: FreeTextQuestion,
  ): Promise<string> {
    return await this.#call(() => this.#delegate.explainQuestion(context, question));
  }

  async generateChangeThesis(context: QuestionContextPackage): Promise<ChangeThesis> {
    return await this.#call(() => this.#delegate.generateChangeThesis(context));
  }

  async evaluateAnswer(
    context: QuestionContextPackage,
    question: FreeTextQuestion,
    answer: string,
  ): Promise<AnswerEvaluation> {
    return await this.#call(() =>
      this.#delegate.evaluateAnswer(context, question, answer),
    );
  }
}
