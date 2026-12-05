import { posix } from "node:path";

import type { SourceChange } from "../domain/schemas";
import type { LineRange } from "../git/staged-files";

const CONTEXT_LINES = 20;
const MAX_REGION_LINES = 160;

const GENERATED_ARTIFACT_DIRECTORIES = new Set([
  ".next",
  ".playwright-mcp",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "out",
  "playwright-report",
  "target",
  "test-results",
]);

const CRUXCUE_CONTROL_FILES = new Set([
  ".cruxcue.yml",
  ".cruxcueignore",
  ".vibecheck.yml",
  ".vibecheckignore",
]);

export function isNonBehavioralSupportPath(file: string): boolean {
  const normalized = file.replaceAll("\\", "/").toLowerCase();
  const parts = normalized.split("/");
  const basename = parts.at(-1) ?? normalized;
  return (
    CRUXCUE_CONTROL_FILES.has(basename) ||
    parts.some((part) => GENERATED_ARTIFACT_DIRECTORIES.has(part)) ||
    /(?:\.log|\.trace|\.map|min\.js|\.class)$/u.test(basename)
  );
}

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".c": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cs": "csharp",
  ".css": "css",
  ".ex": "elixir",
  ".exs": "elixir",
  ".go": "go",
  ".html": "html",
  ".java": "java",
  ".js": "javascript",
  ".jsx": "javascriptreact",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".php": "php",
  ".py": "python",
  ".rb": "ruby",
  ".rs": "rust",
  ".scala": "scala",
  ".sh": "shellscript",
  ".sql": "sql",
  ".swift": "swift",
  ".ts": "typescript",
  ".tsx": "typescriptreact",
  ".vue": "vue",
  ".xml": "xml",
  ".yaml": "yaml",
  ".yml": "yaml",
};

export function detectLanguage(file: string): string {
  const basename = posix.basename(file).toLowerCase();
  if (basename === "dockerfile") return "dockerfile";
  if (basename === "makefile") return "makefile";
  return LANGUAGE_BY_EXTENSION[posix.extname(file).toLowerCase()] ?? "text";
}

export function isProbablyBinary(source: string): boolean {
  if (source.includes("\0")) return true;
  if (source.length === 0) return false;
  const replacementCharacters = [...source].filter(
    (character) => character === "\uFFFD",
  ).length;
  return replacementCharacters / source.length > 0.01;
}

function symbolAtLine(
  language: string,
  lines: readonly string[],
  changedLine: number,
): { readonly symbol?: string; readonly symbolKind?: string } {
  const start = Math.min(lines.length - 1, Math.max(0, changedLine - 1));
  for (let index = start; index >= Math.max(0, start - 80); index -= 1) {
    const line = lines[index] ?? "";
    const patterns: readonly [RegExp, string][] =
      language === "python"
        ? [
            [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, "function"],
            [/^\s*class\s+([A-Za-z_]\w*)\b/, "class"],
          ]
        : language === "go"
          ? [[/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/, "function"]]
          : [
              [/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/, "function"],
              [/^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)\b/, "class"],
              [/^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*[<(]/, "function"],
              [/^\s*def\s+([A-Za-z_]\w*)\b/, "function"],
            ];
    for (const [pattern, symbolKind] of patterns) {
      const match = pattern.exec(line);
      if (match?.[1] !== undefined) return { symbol: match[1], symbolKind };
    }
  }
  return {};
}

export function extractUniversalSourceChanges(
  file: string,
  source: string,
  changedLines: readonly LineRange[],
): SourceChange[] {
  if (
    isNonBehavioralSupportPath(file) ||
    changedLines.length === 0 ||
    source.length === 0 ||
    isProbablyBinary(source)
  ) {
    return [];
  }
  const lines = source.split("\n");
  const language = detectLanguage(file);
  return changedLines.flatMap((range) => {
    const regions: SourceChange[] = [];
    // Split large hunks instead of silently dropping their tail.
    const changedWindowSize = MAX_REGION_LINES - 2 * CONTEXT_LINES;
    for (let start = range.start; start <= range.end; start += changedWindowSize) {
      const end = Math.min(range.end, start + changedWindowSize - 1);
      const lineStart = Math.max(1, start - CONTEXT_LINES);
      const lineEnd = Math.min(lines.length, end + CONTEXT_LINES);
      const symbol = symbolAtLine(language, lines, start);
      regions.push({
        file, language, ...symbol, lineStart, lineEnd,
        changedLines: [{ start, end }],
        source: lines.slice(lineStart - 1, lineEnd).join("\n"),
        analyzer: "universal",
        confidence: symbol.symbol === undefined ? "exact" : "heuristic",
      });
    }
    return regions;
  });
}

export function isLikelyTestFile(file: string): boolean {
  const basename = posix.basename(file).toLowerCase();
  return (
    /(^test_.*|.*_(?:test|tests))\.py$/.test(basename) ||
    /(?:\.(?:test|spec))\.[cm]?[jt]sx?$/.test(basename) ||
    /_test\.go$/.test(basename) ||
    /(?:test|tests)\.(?:java|kt)$/.test(basename) ||
    /(^|\/)(?:test|tests|__tests__|spec)(\/|$)/i.test(file)
  );
}

function normalizedStem(file: string): string {
  return posix
    .basename(file, posix.extname(file))
    .replace(/^(?:test_|spec_)/i, "")
    .replace(/(?:[._-](?:test|tests|spec))$/i, "")
    .toLowerCase();
}

export interface IndexedTextFile {
  readonly file: string;
  readonly source: string;
}

export interface RelevantTest {
  readonly file: string;
  readonly relatedClass: string;
  readonly reason: string;
}

export function discoverRelevantTests(
  changes: readonly SourceChange[],
  candidates: readonly IndexedTextFile[],
): RelevantTest[] {
  const matches = changes.flatMap((change) => {
    const changedStem = normalizedStem(change.file);
    return candidates.flatMap((candidate) => {
      const testStem = normalizedStem(candidate.file);
      const symbolMentioned =
        change.symbol !== undefined &&
        new RegExp(`\\b${change.symbol.replaceAll("$", "\\$")}\\b`).test(
          candidate.source,
        );
      const moduleMatched =
        changedStem.length > 1 &&
        (testStem === changedStem || candidate.source.toLowerCase().includes(changedStem));
      if (!symbolMentioned && !moduleMatched) return [];
      const related = change.symbol ?? posix.basename(change.file);
      return [
        {
          file: candidate.file,
          relatedClass: related,
          reason: symbolMentioned
            ? `Test references changed symbol ${related}.`
            : `Test convention matches changed source ${posix.basename(change.file)}.`,
        },
      ];
    });
  });
  return matches
    .filter(
      (test, index, all) =>
        all.findIndex((candidate) => candidate.file === test.file) === index,
    )
    .slice(0, 3);
}
