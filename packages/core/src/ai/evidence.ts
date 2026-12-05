import type { EvidenceReference, QuestionContextPackage } from "../domain/schemas";

export function referenceForSnippet(snippet: QuestionContextPackage["snippets"][number]): EvidenceReference {
  return {
    file: snippet.file, lineStart: snippet.lineStart, lineEnd: snippet.lineEnd,
    contentHash: snippet.contentHash,
    ...(snippet.symbol === undefined ? {} : { symbol: snippet.symbol }),
    ...(snippet.revision === undefined ? {} : { revision: snippet.revision }),
  };
}

export function resolveEvidenceIndexes(context: QuestionContextPackage, indexes: readonly number[]): EvidenceReference[] {
  if (indexes.length === 0 || new Set(indexes).size !== indexes.length) {
    throw new Error("Evidence must select distinct captured snippet indexes.");
  }
  return indexes.map(index => {
    const snippet = Number.isInteger(index) && index >= 0 ? context.snippets[index] : undefined;
    if (!snippet) throw new Error(`Evidence index ${index} is outside the captured context.`);
    return referenceForSnippet(snippet);
  });
}

export function matchedSnippet(context: QuestionContextPackage, evidence: EvidenceReference) {
  return context.snippets.find(snippet => snippet.file === evidence.file &&
    snippet.symbol === evidence.symbol && snippet.contentHash === evidence.contentHash &&
    (snippet.revision ?? "after") === (evidence.revision ?? "after") &&
    evidence.lineStart >= snippet.lineStart && evidence.lineEnd <= snippet.lineEnd);
}

export function citesChangedLines(context: QuestionContextPackage, evidence: EvidenceReference): boolean {
  const snippet = matchedSnippet(context, evidence);
  return !!snippet && !snippet.contextOnly && ["changed_symbol", "changed_region"].includes(snippet.kind) &&
    (snippet.changedLines === undefined || snippet.changedLines.some(range => range.start <= evidence.lineEnd && range.end >= evidence.lineStart));
}
