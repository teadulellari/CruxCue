import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const extensionRequire = createRequire(
  join(root, "packages/vscode-extension/package.json"),
);
const { transform } = extensionRequire("esbuild");
const source = await readFile(
  join(root, "packages/vscode-extension/src/workflow-panel.ts"),
  "utf8",
);
const rendererStart = source.indexOf("function focusedWebviewHtml(");
if (rendererStart < 0) throw new Error("Focused webview renderer not found.");
const compiled = await transform(source.slice(rendererStart), {
  loader: "ts",
  format: "esm",
  target: "es2022",
});
const renderer = await import(
  `data:text/javascript;base64,${Buffer.from(
    `${compiled.code}\nexport { focusedWebviewHtml };`,
  ).toString("base64")}`
);

const state = {
  phase: "question_ready",
  busy: null,
  error: null,
  preparationPaused: false,
  settings: {
    provider: "codex",
    openrouterModel: "openai/gpt-5.6-terra",
    codexModel: "default",
    codexExecutablePath: "codex",
    providerTimeoutMs: 60000,
    automaticFallback: true,
    openrouterFallbackModels: ["openai/gpt-5.6-luna", "openrouter/free"],
    openrouterConnected: false,
    codexConnected: true,
    openrouterDetail: "API key not configured",
    codexDetail: "Connected locally",
  },
  hasApiKey: true,
  contextConsentRequired: false,
  analysis: {
    identity: {
      changeId: "sha256:5e2d…8ab1",
      branch: "feature/bulk-discounts",
    },
    changedFiles: ["src/pricing.ts", "test/pricing.test.ts"],
    risk: {
      level: "medium",
      reasons: ["Runtime pricing behavior changed."],
      reasonCodes: ["runtime_behavior"],
    },
    changeMap: {
      entryPoints: ["calculateTotal"],
      callers: [],
      callees: [],
      dependencies: [],
      sideEffects: [],
      transactions: [],
      cacheInteractions: [],
      configurationKeys: [],
      rollbackLocations: ["src/pricing.ts:4"],
      unknowns: [],
    },
  },
  context: {
    provider: "codex",
    model: "default",
    approximateBytes: 4820,
    snippets: [
      {
        file: "src/pricing.ts",
        lineStart: 1,
        lineEnd: 8,
        redactions: [],
        content: "export function calculateTotal(…) { … }",
      },
      {
        file: "test/pricing.test.ts",
        lineStart: 1,
        lineEnd: 12,
        redactions: [],
        content: "it('applies the bulk discount', …)",
      },
    ],
  },
  thesis: null,
  changeBrief: {
    goal: { origin: "inferred", summary: "Apply a bulk discount to large orders." },
    whatChanged: {
      summary: "Pricing now reduces totals by 10% when quantity reaches ten.",
    },
    importantAreas: ["pricing", "boundary conditions", "tests"],
    mainRisk: { summary: "The quantity boundary could discount the wrong orders." },
    validation: { summary: "Unit tests cover quantities below, at, and above ten." },
    unresolved: [],
  },
  question: {
    id: "question-1",
    type: "free_text",
    knowledgeArea: "failure_risk",
    question:
      "What happens at the quantity boundary, and which test proves that nine items are not discounted?",
    evidence: [
      { file: "src/pricing.ts", lineStart: 3, lineEnd: 6 },
      { file: "test/pricing.test.ts", lineStart: 4, lineEnd: 11 },
    ],
  },
  evaluation: null,
  receipt: null,
  gateState: "required",
  attemptCount: 0,
  hintLevel: null,
  requiresRestatement: false,
  questionNumber: 1,
  questionTotal: 2,
  requiredQuestionNumber: 1,
  blockingQuestionTotal: 2,
  requiredQuestionTarget: 2,
  passedQuestions: 0,
  completedAnswers: [],
  replacementCount: 0,
  rephraseCount: 0,
  originalQuestionWording: null,
  questionExplanation: null,
  learningProfile: null,
  pushGateEnabled: true,
  branchSummaryRequired: false,
  selectedPathCount: null,
  unstagedFileCount: 2,
  ignoredStagedFileCount: 0,
  relatedUnselectedFiles: [],
  groupSuggestions: [],
  draft: null,
  notice: null,
  revision: null,
};

const nonce = "marketplace-preview";
let html = renderer.focusedWebviewHtml(nonce);
html = html.replace(
  ":root {",
  `:root {
      --vscode-editor-background: #0b1020;
      --vscode-editor-foreground: #e7edf7;
      --vscode-descriptionForeground: #9eabc0;
      --vscode-panel-border: #28344a;
      --vscode-sideBar-background: #11192b;
      --vscode-input-background: #080d19;
      --vscode-button-background: #20b997;
      --vscode-button-foreground: #06110f;
      --vscode-textLink-foreground: #52d6b5;
      --vscode-focusBorder: #52d6b5;
      --vscode-testing-iconPassed: #42d392;
      --vscode-testing-iconFailed: #ff6b6b;
      --vscode-editorWarning-foreground: #f5c451;
      --vscode-font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --vscode-editor-font-family: "SFMono-Regular", Consolas, monospace;`,
);
html = html.replace(
  "    const vscode = acquireVsCodeApi();",
  `    const previewState = ${JSON.stringify(state)};
    const vscode = {
      postMessage(message) {
        if (message.type === 'ready') {
          queueMicrotask(() => window.postMessage({ type: 'state', state: previewState }, '*'));
        }
      }
    };`,
);

const outputDirectory = join(root, "output", "playwright");
await mkdir(outputDirectory, { recursive: true });
await writeFile(join(outputDirectory, "marketplace-preview.html"), html);
process.stdout.write(`${join(outputDirectory, "marketplace-preview.html")}\n`);
