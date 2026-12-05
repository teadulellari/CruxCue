import type { AnswerEvaluator } from "./answer-evaluator";
import {
  CodexQuestionProvider,
  type CodexQuestionProviderOptions,
} from "./codex-question-provider";
import type { ChangeThesisProvider } from "./change-thesis";
import {
  OpenRouterQuestionProvider,
  type OpenRouterQuestionProviderOptions,
} from "./openrouter-question-provider";
import type { QuestionExplainer } from "./question-explanation";
import type { QuestionProvider, QuestionRephraser } from "./question-provider";

export type AiProviderId = "openrouter" | "codex";

export interface AiProvider
  extends QuestionProvider,
    QuestionRephraser,
    QuestionExplainer,
    AnswerEvaluator,
    ChangeThesisProvider {}

export type AiProviderOptions =
  | ({ readonly provider: "openrouter" } & OpenRouterQuestionProviderOptions)
  | ({ readonly provider: "codex" } & CodexQuestionProviderOptions);

export function isAiProviderId(candidate: string): candidate is AiProviderId {
  return candidate === "openrouter" || candidate === "codex";
}

export function createAiProvider(options: AiProviderOptions): AiProvider {
  switch (options.provider) {
    case "openrouter":
      return new OpenRouterQuestionProvider(options);
    case "codex":
      return new CodexQuestionProvider(options);
  }
}
