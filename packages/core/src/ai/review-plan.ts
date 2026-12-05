import { createHash } from "node:crypto";
import { ReviewPlanSchema, type BehaviorFinding, type ChangeThesis, type QuestionContextPackage, type ReviewConcept, type ReviewPlan } from "../domain/schemas";
import { citesChangedLines, matchedSnippet } from "./evidence";
import { isLightweightReviewConcept } from "./review-language";

export class QuestionQualityError extends Error {
  constructor(message: string) {
    super(`Question quality check: ${message}`);
    this.name = "QuestionQualityError";
  }
}

function normalized(value: string): string { return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }

function exclusionReason(finding: BehaviorFinding): string | undefined {
  const assessment = finding.answerability;
  if (assessment ? assessment.status !== "supported" || assessment.blockingUnknowns.length > 0 : finding.unknowns.length > 0) {
    return `Missing context for ${finding.id}: ${(assessment?.blockingUnknowns.length ? assessment.blockingUnknowns : assessment ? [assessment.reason] : finding.unknowns).join("; ")}`;
  }
  if (finding.confidence < 0.7) return `${finding.id}: insufficient confidence in the scoped answer`;
  if (!isLightweightReviewConcept(finding.requiredConcept)) return `${finding.id}: the understanding target needs simpler wording`;
  if (finding.impact < 3 && finding.relevance < 4) return `${finding.id}: low consequence and relevance`;
  return undefined;
}

export function buildReviewPlan(context: QuestionContextPackage, thesis: ChangeThesis, requiredQuestionCount: number): ReviewPlan {
  if (!Number.isInteger(requiredQuestionCount) || requiredQuestionCount < 1 || requiredQuestionCount > 3) {
    throw new QuestionQualityError("Repository policy must request between one and three questions; no quota is silently truncated.");
  }
  const findings = thesis.findings;
  if (findings === undefined) throw new QuestionQualityError("This analysis predates behavior findings. Prepare a fresh review.");
  if (new Set(findings.map(f => f.id)).size !== findings.length) throw new QuestionQualityError("Behavior finding IDs must be unique.");
  for (const finding of findings) {
    if (!finding.evidence.every(e => matchedSnippet(context, e)) || !finding.evidence.some(e => citesChangedLines(context, e))) {
      throw new QuestionQualityError(`Finding ${finding.id} lacks valid changed-line evidence. Analyze the change again.`);
    }
  }
  const ranked = findings.filter(f => exclusionReason(f) === undefined)
    .map(finding => ({ finding, score: finding.impact * 12 + finding.relevance * 8 }))
    .sort((a, b) => b.score - a.score || a.finding.id.localeCompare(b.finding.id));
  const selected: typeof ranked = [];
  const conceptsSeen = new Set<string>();
  while (selected.length < requiredQuestionCount) {
    // Prefer another behavior when scores are close; never crowd out a much more consequential finding.
    const next = ranked.filter(item => !selected.includes(item) && !conceptsSeen.has(normalized(item.finding.requiredConcept)))
      .sort((a, b) => {
        const adjusted = (item: typeof a) => item.score - (selected.some(s => normalized(s.finding.behaviorKey) === normalized(item.finding.behaviorKey)) ? 10 : 0);
        return adjusted(b) - adjusted(a) || a.finding.id.localeCompare(b.finding.id);
      })[0];
    if (!next) break;
    selected.push(next); conceptsSeen.add(normalized(next.finding.requiredConcept));
  }
  if (selected.length < requiredQuestionCount) {
    const reasons = findings.map(exclusionReason).filter(Boolean).slice(0, 4).join("; ");
    throw new QuestionQualityError(`Only ${selected.length} distinct, supported topics were found; policy requires ${requiredQuestionCount}. ${reasons ? `Excluded topics: ${reasons}. ` : ""}Add relevant context, narrow the Change Set, or explicitly review the repository policy. No generic questions or receipt were created.`);
  }
  const concepts = selected.map(({ finding, score }): ReviewConcept => ({
    id: `review-${createHash("sha256").update(`${finding.behaviorKey}\0${finding.knowledgeArea}\0${finding.requiredConcept}`).digest("hex").slice(0, 16)}`,
    knowledgeArea: finding.knowledgeArea, summary: finding.summary,
    requiredConcept: finding.requiredConcept, evidence: finding.evidence,
    importance: score, confidence: finding.confidence,
    signals: [finding.knowledgeArea === "failure_risk" ? "failure_impact" : "primary_behavior"],
    finding,
  }));
  return ReviewPlanSchema.parse({ version: 1, changeId: context.changeId, riskLevel: context.risk.level, requiredQuestionCount, concepts });
}
