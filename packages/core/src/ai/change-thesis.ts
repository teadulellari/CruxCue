import { citesChangedLines, matchedSnippet } from "./evidence";
import {
  ChangeThesisSchema,
  type ChangeThesis,
  type QuestionContextPackage,
} from "../domain/schemas";

export interface ChangeThesisProvider {
  generateChangeThesis(context: QuestionContextPackage): Promise<ChangeThesis>;
}

const CLAIM_KEYS = [
  "problem",
  "behavior",
  "runtimeFlow",
  "invariant",
  "risk",
  "validation",
  "rollback",
] as const;

export function validateGroundedChangeThesis(
  candidate: unknown,
  context: QuestionContextPackage,
): ChangeThesis {
  const thesis = ChangeThesisSchema.parse(candidate);
  let behaviorReferencesChangedRegion = false;

  for (const key of CLAIM_KEYS) {
    const claim = thesis[key];
    for (const evidence of claim.evidence) {
      const snippet = context.snippets.find(
        (candidateSnippet) =>
          candidateSnippet.file === evidence.file &&
          candidateSnippet.contentHash === evidence.contentHash &&
        (candidateSnippet.revision ?? "after") === (evidence.revision ?? "after") &&
          candidateSnippet.symbol === evidence.symbol &&
          evidence.lineStart >= candidateSnippet.lineStart &&
          evidence.lineEnd <= candidateSnippet.lineEnd,
      );
      if (snippet === undefined) {
        throw new Error(
          `Change Thesis cites evidence outside the captured context: ${evidence.file}:${evidence.lineStart}-${evidence.lineEnd}.`,
        );
      }
      if (
        key === "behavior" &&
        !snippet.contextOnly && ["changed_symbol", "changed_region"].includes(snippet.kind)
      ) {
        behaviorReferencesChangedRegion = true;
      }
    }
  }

  if (!behaviorReferencesChangedRegion) {
    throw new Error(
      "The Change Thesis behavior claim must cite a changed-region snippet.",
    );
  }
  for (const finding of thesis.findings ?? []) {
    if (!finding.evidence.every(e => matchedSnippet(context, e)) || !finding.evidence.some(e => citesChangedLines(context, e))) {
      throw new Error(`Behavior finding ${finding.id} must cite captured changed lines.`);
    }
  }
  return thesis;
}

export async function generateChangeThesis(
  context: QuestionContextPackage,
  provider: ChangeThesisProvider,
): Promise<ChangeThesis> {
  return validateGroundedChangeThesis(
    await provider.generateChangeThesis(context),
    context,
  );
}
