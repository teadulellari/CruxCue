import { posix } from "node:path";
import type { StagedAnalysisSnapshot } from "../domain/schemas";
import { listIndexedFiles, readIndexedFile } from "../git/staged-files";
import type { GitEnvironment } from "../git/git-command";
import { isIgnoredRepositoryPath, loadRepositoryPolicy } from "../receipt/repository-policy";
import { isNonBehavioralSupportPath, isLikelyTestFile } from "../analyzer/universal-analyzer";

const COMMON = new Set(["return", "function", "class", "const", "import", "export", "public", "private", "string", "number", "true", "false", "null", "undefined", "async", "await", "self", "this", "void", "error"]);

export function changedIdentifiers(snapshot: StagedAnalysisSnapshot): string[] {
  const identifiers = snapshot.sourceChanges.flatMap(change => {
    const lines = change.source.split("\n");
    const changed = change.changedLines.flatMap(range => lines.slice(range.start - change.lineStart, range.end - change.lineStart + 1)).join("\n");
    return [change.symbol?.split(".").at(-1) ?? "", ...(changed.match(/\b[A-Za-z_][A-Za-z_0-9]{3,}\b/g) ?? [])];
  });
  return [...new Set(identifiers)].filter(term => term.length > 3 && term.length <= 80 && !COMMON.has(term.toLowerCase())).slice(0, 40);
}

/** A bounded local search; every read uses the same candidate index and privacy policy. */
export async function supportingSourceWindows(snapshot: StagedAnalysisSnapshot, alreadyIncluded: ReadonlySet<string>, environment?: GitEnvironment) {
  const terms = changedIdentifiers(snapshot);
  if (!terms.length) return { windows: [], limitations: ["No specific changed identifiers were available for related-source lookup."] };
  const root = snapshot.identity.repositoryRoot;
  const policy = await loadRepositoryPolicy(root, { ...(environment === undefined ? {} : { environment }) });
  const changedDirectories = new Set(snapshot.changedFiles.map(file => posix.dirname(file)));
  const candidates = (await listIndexedFiles(root, environment)).filter(file =>
    !alreadyIncluded.has(file) && !isIgnoredRepositoryPath(file, policy.ignoredPaths) &&
    !isNonBehavioralSupportPath(file) && !isLikelyTestFile(file) && /\.(?:ts|tsx|js|jsx|py|java|go|rs|rb|cs)$/.test(file))
    .sort((a, b) => Number(changedDirectories.has(posix.dirname(b))) - Number(changedDirectories.has(posix.dirname(a))) || a.localeCompare(b));
  const windows: { file: string; content: string; lineStart: number; lineEnd: number; score: number }[] = [];
  const limitations = ["Related-source lookup matches identifiers; it does not prove a runtime dependency."];
  if (candidates.length > 80) limitations.push("Related-source lookup searched only 80 candidate files, preferring changed directories.");
  for (const file of candidates.slice(0, 80)) {
    const source = await readIndexedFile(root, file, environment);
    if (source.includes("\0") || Buffer.byteLength(source, "utf8") > 100_000) {
      limitations.push(`${file}: related-source lookup skipped binary or oversized content.`);
      continue;
    }
    const lines = source.split("\n");
    const scored = lines.map((line, index) => ({ index, score: terms.filter(term => new RegExp(`\\b${term}\\b`).test(line)).length }))
      .filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
    const best = scored[0];
    if (!best) continue;
    const start = Math.max(0, best.index - 20);
    const content = lines.slice(start, start + 120).join("\n");
    windows.push({ file, content, lineStart: start + 1, lineEnd: start + content.split("\n").length, score: best.score });
  }
  if (windows.length > 4) limitations.push("Only the four strongest identifier-matched supporting windows were included.");
  return { windows: windows.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, 4), limitations };
}
