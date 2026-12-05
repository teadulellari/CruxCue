import {
  ChangeBriefSchema,
  type ChangeBrief,
  type ChangeThesis,
  type QuestionContextPackage,
  type WorkContext,
} from "../domain/schemas";

function firstSentence(value: string): string {
  const text = value.replace(/\s+/gu, " ").trim();
  return text.match(/^.*?[.!?](?:\s|$)/u)?.[0]?.trim() ?? text;
}

function providedGoal(workContext: WorkContext | undefined): string | undefined {
  if (workContext?.goal !== undefined) return firstSentence(workContext.goal);
  const source = workContext?.sources[0];
  return source === undefined ? undefined : firstSentence(source.content);
}

function importantAreas(context: QuestionContextPackage): string[] {
  const material = [
    ...context.risk.reasons,
    ...(context.changeMap?.dependencies.map((dependency) => dependency.type) ?? []),
    ...(context.changeMap?.sideEffects.map((effect) => effect.kind) ?? []),
  ].join(" ").toLowerCase();
  const areas = [
    [/auth|security|permission|credential|secret|token/u, "Security and access"],
    [/database|migration|transaction|repository|persist|sql/u, "Data and persistence"],
    [/api|endpoint|contract|controller|request|response/u, "API behavior"],
    [/config|environment|property|feature.?flag/u, "Configuration"],
    [/concurr|async|scheduled|thread|race/u, "Concurrency and asynchronous work"],
    [/cache/u, "Caching"],
    [/payment|billing|price|discount/u, "Business rules"],
  ] as const;
  const matched = areas
    .filter(([pattern]) => pattern.test(material))
    .map(([, label]) => label);
  return matched.length > 0 ? matched.slice(0, 4) : ["Runtime behavior"];
}

function unresolvedItems(
  thesis: ChangeThesis,
  context: QuestionContextPackage,
): string[] {
  const uncertainties = [
    ...(thesis.findings?.flatMap(finding => finding.unknowns) ?? []),
    thesis.behavior.uncertainty,
    thesis.runtimeFlow.uncertainty,
    thesis.risk.uncertainty,
    thesis.validation.uncertainty,
    thesis.rollback.uncertainty,
  ].filter((item): item is string => item !== undefined);
  if (uncertainties.length > 0) return [...new Set(uncertainties)].slice(0, 5);

  const unresolved: string[] = [];
  if (thesis.runtimeFlow.confidence < 0.7) {
    unresolved.push("The complete runtime path could not be confirmed from the captured evidence.");
  }
  if (thesis.validation.confidence < 0.7 || !context.snippets.some(
    (snippet) => snippet.kind === "relevant_test",
  )) {
    unresolved.push("Direct validation coverage could not be confirmed.");
  }
  return unresolved;
}

export function buildChangeBrief(
  context: QuestionContextPackage,
  thesis: ChangeThesis,
  workContext: WorkContext | undefined = context.workContext,
): ChangeBrief {
  const goal = providedGoal(workContext);
  return ChangeBriefSchema.parse({
    version: 1,
    goal: {
      summary: goal ?? thesis.problem.summary,
      origin: goal === undefined ? "inferred" : "provided",
      evidence: goal === undefined ? thesis.problem.evidence : [],
      confidence: goal === undefined ? thesis.problem.confidence : 1,
    },
    whatChanged: {
      summary: thesis.behavior.summary,
      evidence: thesis.behavior.evidence,
      confidence: thesis.behavior.confidence,
    },
    importantAreas: thesis.findings?.length ? [...new Set(thesis.findings.filter(f => f.impact >= 3 || f.relevance >= 4).map(f => f.behaviorKey))].slice(0, 8).map(key => key.slice(0, 100)) : importantAreas(context),
    mainRisk: {
      summary: thesis.risk.summary,
      evidence: thesis.risk.evidence,
      confidence: thesis.risk.confidence,
    },
    validation: {
      summary: thesis.validation.summary,
      evidence: thesis.validation.evidence,
      confidence: thesis.validation.confidence,
    },
    unresolved: unresolvedItems(thesis, context),
  });
}
