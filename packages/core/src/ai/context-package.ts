import { changedIdentifiers, supportingSourceWindows } from "./supporting-context";
import { coversLineRanges } from "../analyzer/evidence-coverage";
import { createHash } from "node:crypto";

import {
  WorkContextSchema,
  QuestionContextPackageSchema,
  type QuestionContextPackage,
  type StagedAnalysisSnapshot,
  type WorkContext,
  type SourceChange,
} from "../domain/schemas";
import { readIndexedFile } from "../git/staged-files";
import type { GitEnvironment } from "../git/git-command";
import { redactSecrets } from "../privacy/redaction";

const MAX_SYMBOL_LINES = 200;
const MAX_CALLER_LINES = 120;
const MAX_TEST_LINES = 200;

function digest(content: string): string {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
}

function selectWindow(
  source: string,
  centerLine: number,
  limit: number,
): { readonly content: string; readonly lineStart: number; readonly lineEnd: number } {
  const lines = source.split("\n");
  const lineStart = Math.max(1, centerLine - 20);
  const selected = lines.slice(lineStart - 1, lineStart - 1 + limit);
  return {
    content: selected.join("\n"),
    lineStart,
    lineEnd: lineStart + Math.max(0, selected.length - 1),
  };
}

function byteSizeWithStableEstimate(
  value: Omit<QuestionContextPackage, "approximateBytes">,
): number {
  let estimate = 0;
  for (;;) {
    const next = Buffer.byteLength(
      JSON.stringify({ ...value, approximateBytes: estimate }),
      "utf8",
    );
    if (next === estimate) return next;
    estimate = next;
  }
}

export class IncompleteEvidenceError extends Error {
  constructor(details: string) {
    super(`Review evidence is incomplete: ${details} Select a smaller Change Set or review the omitted files separately.`);
    this.name = "IncompleteEvidenceError";
  }
}

// Windows are centered on changed lines, not the beginning of a long method.
function changedWindows(change: SourceChange) {
  const lines = change.source.split("\n");
  const windows: { start: number; end: number }[] = [];
  for (const range of change.changedLines) {
    for (let start = range.start; start <= range.end; start += MAX_SYMBOL_LINES - 40) {
      const end = Math.min(range.end, start + MAX_SYMBOL_LINES - 41);
      const next = { start: Math.max(change.lineStart, start - 20), end: Math.min(change.lineEnd, end + 20) };
      const previous = windows.at(-1);
      if (previous && next.start <= previous.end + 1 && next.end - previous.start + 1 <= MAX_SYMBOL_LINES) previous.end = Math.max(previous.end, next.end);
      else windows.push(next);
    }
  }
  if (!coversLineRanges(change.changedLines, windows)) throw new IncompleteEvidenceError(`${change.file} has uncovered changed lines.`);
  return windows.map(window => ({
    lineStart: window.start, lineEnd: window.end,
    content: lines.slice(window.start - change.lineStart, window.end - change.lineStart + 1).join("\n"),
  }));
}

export function workContextFromGoal(goal?: string): WorkContext | undefined {
  if (!goal?.trim()) return undefined;
  const redacted = redactSecrets(goal.trim());
  return WorkContextSchema.parse({ version: 1, goal: redacted.content, goalRedactions: redacted.redactions, sources: [] });
}

export interface BuildQuestionContextOptions {
  readonly provider: string;
  readonly model: string;
  readonly gitEnvironment?: GitEnvironment;
  readonly workContext?: WorkContext;
  readonly goal?: string | undefined;
}

export async function buildQuestionContextPackage(
  snapshot: StagedAnalysisSnapshot,
  options: BuildQuestionContextOptions,
): Promise<QuestionContextPackage> {
  if (snapshot.coverage?.complete !== true) {
    const details = snapshot.coverage?.omissions.map(item => `${item.file}: ${item.reason}`).join("; ") ?? "This analysis predates complete diff coverage; analyze it again.";
    throw new IncompleteEvidenceError(details);
  }
  if (snapshot.sourceChanges.length === 0) {
    throw new Error(
      "No supported changed text region is available for an Understanding Check.",
    );
  }

  const changedSnippets = snapshot.sourceChanges.flatMap(change => changedWindows(change).map(window => {
    const redacted = redactSecrets(window.content);
    return {
      kind: change.analyzer === "java" && change.symbol !== undefined ? "changed_symbol" as const : "changed_region" as const,
      file: change.file,
      changeType: change.changeType,
      contextOnly: change.contextOnly,
      changedLines: change.contextOnly ? [] : change.changedLines.map(range => ({ start: Math.max(window.lineStart, range.start), end: Math.min(window.lineEnd, range.end) })).filter(range => range.start <= range.end),
      ...(change.revision === undefined ? {} : { revision: change.revision }),
      ...(change.symbol === undefined ? {} : { symbol: change.symbol }),
      lineStart: window.lineStart, lineEnd: window.lineEnd,
      content: redacted.content, contentHash: digest(redacted.content), redactions: [...redacted.redactions],
    };
  }));

  const supportingLimitations = ["Unchanged code outside captured windows is not included; this is not whole-program analysis."];
  if (snapshot.changeMap.callers.length > 2) supportingLimitations.push("Only the first two distinct caller files are included.");
  if (snapshot.relevantTests.length > 3) supportingLimitations.push("Only the first three relevant test files are included.");
  const callerSnippets = await Promise.all(
    snapshot.changeMap.callers
      .filter(
        (caller, index, callers) =>
          callers.findIndex((candidate) => candidate.file === caller.file) ===
          index,
      )
      .slice(0, 2)
      .map(async (caller) => {
        const source = await readIndexedFile(
          snapshot.identity.repositoryRoot,
          caller.file,
          options.gitEnvironment,
        );
        const selected = selectWindow(
          source,
          caller.lineStart,
          MAX_CALLER_LINES,
        );
        const redacted = redactSecrets(selected.content);
        return {
          kind: "caller" as const,
          file: caller.file,
          symbol: caller.caller,
          lineStart: selected.lineStart,
          lineEnd: selected.lineEnd,
          content: redacted.content,
          contentHash: digest(redacted.content),
          redactions: [...redacted.redactions],
        };
      }),
  );

  const testSnippets = await Promise.all(
    snapshot.relevantTests.slice(0, 3).map(async (test) => {
      const source = await readIndexedFile(
        snapshot.identity.repositoryRoot,
        test.file,
        options.gitEnvironment,
      );
      const terms = changedIdentifiers(snapshot);
      const lines = source.split("\n");
      const match = lines.map((line, index) => ({ index, score: terms.filter(term => new RegExp(`\\b${term}\\b`).test(line)).length }))
        .filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index)[0]?.index ?? -1;
      const window = selectWindow(source, match < 0 ? 1 : match + 1, MAX_TEST_LINES);
      const selected = window.content;
      if (source.split("\n").length > MAX_TEST_LINES) supportingLimitations.push(`${test.file}: supporting test content outside lines ${window.lineStart}–${window.lineEnd} is omitted.`);
      const redacted = redactSecrets(selected);
      return {
        kind: "relevant_test" as const,
        file: test.file,
        symbol: test.relatedClass,
        lineStart: window.lineStart,
        lineEnd: window.lineEnd,
        content: redacted.content,
        contentHash: digest(redacted.content),
        redactions: [...redacted.redactions],
      };
    }),
  );

  const related = await supportingSourceWindows(snapshot, new Set([...snapshot.changedFiles, ...callerSnippets.map(s => s.file), ...testSnippets.map(s => s.file)]), options.gitEnvironment);
  supportingLimitations.push(...related.limitations);
  const relatedSnippets = related.windows.map(window => {
    const redacted = redactSecrets(window.content);
    return { kind: "related_source" as const, file: window.file, lineStart: window.lineStart, lineEnd: window.lineEnd,
      content: redacted.content, contentHash: digest(redacted.content), redactions: [...redacted.redactions] };
  });

  const includedFiles = new Set(
    [...changedSnippets, ...callerSnippets, ...testSnippets, ...relatedSnippets].map(
      (snippet) => snippet.file,
    ),
  );
  const workContext = options.workContext ?? workContextFromGoal(options.goal);
  const base = {
    version: 1 as const,
    coverage: snapshot.coverage,
    supportingLimitations,
    changeId: snapshot.identity.changeId,
    risk: snapshot.risk,
    provider: options.provider,
    model: options.model,
    snippets: [...changedSnippets, ...callerSnippets, ...testSnippets, ...relatedSnippets],
    excludedFiles: snapshot.changedFiles.filter((file) => !includedFiles.has(file)),
    changeMap: snapshot.changeMap,
    ...(workContext === undefined ? {} : { workContext }),
  };

  const approximateBytes = byteSizeWithStableEstimate(base);
  if (approximateBytes > 256_000) throw new IncompleteEvidenceError(`The complete context is ${approximateBytes} bytes, exceeding the 256,000-byte limit.`);
  return QuestionContextPackageSchema.parse({ ...base, approximateBytes });
}
