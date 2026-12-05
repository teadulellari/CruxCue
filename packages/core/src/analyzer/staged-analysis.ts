import { coversLineRanges } from "./evidence-coverage";
import { posix } from "node:path";

import {
  StagedAnalysisSnapshotSchema,
  type ChangeMap,
  type JavaSymbolChange,
  type RiskReasonCode,
  type SourceChange,
  type StagedAnalysisSnapshot,
} from "../domain/schemas";
import { captureChangeIdentity } from "../git/change-identity";
import {
  changedLineSides,
  readTreeFile,
  listIndexedFiles,
  listIndexedJavaFiles,
  listIndexedJavaTests,
  listStagedFiles,
  readIndexedFile,
} from "../git/staged-files";
import {
  isIgnoredRepositoryPath,
  loadRepositoryPolicy,
} from "../receipt/repository-policy";
import type { GitEnvironment } from "../git/git-command";
import {
  extractChangedJavaSymbols,
  extractLexicalJavaCallers,
  type LexicalJavaCaller,
} from "./java-parser";
import {
  discoverRelevantTests,
  extractUniversalSourceChanges,
  isNonBehavioralSupportPath,
  isLikelyTestFile,
} from "./universal-analyzer";

const LOW_RISK_EXTENSIONS = new Set([".md", ".txt", ".adoc", ".rst"]);

function risk(
  level: "low" | "medium" | "high",
  reasonCode: RiskReasonCode,
  reason: string,
): StagedAnalysisSnapshot["risk"] {
  return { level, reasons: [reason], reasonCodes: [reasonCode] };
}

function assessRisk(
  changedFiles: readonly string[],
  javaChanges: readonly JavaSymbolChange[],
  sourceChanges: readonly SourceChange[],
  highRiskPaths: readonly string[],
): StagedAnalysisSnapshot["risk"] {
  if (changedFiles.length === 0) {
    return risk("low", "no_staged_changes", "No changed files were found.");
  }

  const reviewableFiles = changedFiles.filter(
    (file) => !isNonBehavioralSupportPath(file),
  );
  if (reviewableFiles.length === 0) {
    return risk(
      "low",
      "documentation_only",
      "Only CruxCue settings, generated logs, or build artifacts changed.",
    );
  }

  const highRiskFile = reviewableFiles.find((file) =>
    highRiskPaths.some((pattern) => posix.matchesGlob(file, pattern)),
  );
  if (highRiskFile !== undefined) {
    return risk(
      "high",
      "high_risk_path",
      `Known high-risk path changed: ${highRiskFile}`,
    );
  }

  const incompleteParse = javaChanges.find((change) => change.parserHasError);
  if (
    incompleteParse !== undefined ||
    (reviewableFiles.some((file) => file.endsWith(".java")) &&
      javaChanges.length === 0)
  ) {
    return risk(
      "high",
      "parser_incomplete",
      incompleteParse === undefined
        ? "A Java change could not be resolved to a complete symbol."
        : `Java parsing was incomplete for ${incompleteParse.className}.${incompleteParse.symbolName}.`,
    );
  }

  if (
    reviewableFiles.every((file) =>
      LOW_RISK_EXTENSIONS.has(posix.extname(file).toLowerCase()),
    )
  ) {
    return risk(
      "low",
      "documentation_only",
      "Only documentation or plain-text files changed.",
    );
  }

  const securityChange = javaChanges.find((change) =>
    change.annotations.some((annotation) =>
      [
        "PreAuthorize",
        "PostAuthorize",
        "PreFilter",
        "PostFilter",
        "Secured",
        "RolesAllowed",
      ].includes(annotation),
    ),
  );
  if (securityChange !== undefined) {
    return risk(
      "high",
      "security_boundary",
      `Authentication or authorization behavior changed in ${securityChange.className}.${securityChange.symbolName}.`,
    );
  }

  const destructiveChange = javaChanges.find((change) =>
    change.repositoryOperations.some((operation) => operation.kind === "delete"),
  );
  if (destructiveChange !== undefined) {
    return risk(
      "high",
      "destructive_operation",
      `A destructive repository operation changed in ${destructiveChange.className}.${destructiveChange.symbolName}.`,
    );
  }

  const transactionalChange = javaChanges.find((change) =>
    change.annotations.includes("Transactional"),
  );
  if (transactionalChange !== undefined) {
    return risk(
      "high",
      "transaction_boundary",
      `Transaction behavior changed in ${transactionalChange.className}.${transactionalChange.symbolName}.`,
    );
  }

  const concurrencyChange = javaChanges.find((change) =>
    /\b(synchronized|Lock|Atomic\w+|Executor|CompletableFuture)\b/.test(
      change.source,
    ),
  );
  if (concurrencyChange !== undefined) {
    return risk(
      "high",
      "concurrency_behavior",
      `Concurrency behavior changed in ${concurrencyChange.className}.${concurrencyChange.symbolName}.`,
    );
  }

  const publicApiChange = javaChanges.find((change) =>
    ["RestController", "Controller"].includes(change.springStereotype ?? ""),
  );
  if (publicApiChange !== undefined) {
    return risk(
      "high",
      "public_api_contract",
      `A public Spring API contract changed in ${publicApiChange.className}.${publicApiChange.symbolName}.`,
    );
  }

  const infrastructureFile = changedFiles.find((file) =>
    /(^|\/)(Dockerfile|compose\.ya?ml|terraform|k8s|kubernetes|\.github\/workflows)(\/|$|\.)/i.test(
      file,
    ),
  );
  if (infrastructureFile !== undefined) {
    return risk(
      "high",
      "infrastructure_configuration",
      `Infrastructure or deployment configuration changed: ${infrastructureFile}`,
    );
  }

  const cacheChange = javaChanges.find((change) =>
    change.annotations.some((annotation) =>
      ["Cacheable", "CacheEvict", "CachePut", "Caching"].includes(annotation),
    ),
  );
  if (cacheChange !== undefined) {
    return risk(
      "medium",
      "cache_behavior",
      `Cache behavior changed in ${cacheChange.className}.${cacheChange.symbolName}.`,
    );
  }

  const backgroundChange = javaChanges.find((change) =>
    change.annotations.some((annotation) =>
      ["Async", "Scheduled"].includes(annotation),
    ),
  );
  if (backgroundChange !== undefined) {
    return risk(
      "medium",
      "async_or_scheduled_behavior",
      `Background execution behavior changed in ${backgroundChange.className}.${backgroundChange.symbolName}.`,
    );
  }

  const repositoryChange = javaChanges.find(
    (change) => change.repositoryOperations.length > 0,
  );
  if (repositoryChange !== undefined) {
    return risk(
      "medium",
      "repository_operation",
      `Repository data access changed in ${repositoryChange.className}.${repositoryChange.symbolName}.`,
    );
  }

  if (
    javaChanges.length > 0 ||
    reviewableFiles.some((file) => file.endsWith(".java"))
  ) {
    const springChange = javaChanges.find(
      (change) => change.springStereotype !== undefined,
    );
    return risk(
      "medium",
      springChange === undefined ? "java_behavior" : "spring_behavior",
      springChange === undefined
        ? "Java behavior changed."
        : `Behavior changed in Spring @${springChange.springStereotype} ${springChange.className}.`,
    );
  }

  const language = sourceChanges[0]?.language;
  return risk(
    "medium",
    "behavioral_source_change",
    language === undefined || language === "text"
      ? "A behavioral or configuration change requires universal diff analysis."
      : `Behavior changed in ${language} source.`,
  );
}

function symbolId(change: JavaSymbolChange): string {
  return `${change.className}.${change.symbolName}`;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function uniqueCalls<T extends ChangeMap["callers"][number]>(
  calls: readonly T[],
): T[] {
  return calls.filter(
    (call, index, all) =>
      all.findIndex(
        (candidate) =>
          candidate.caller === call.caller &&
          candidate.callee === call.callee &&
          candidate.file === call.file &&
          candidate.lineStart === call.lineStart,
      ) === index,
  );
}

function buildChangeMap(
  javaChanges: readonly JavaSymbolChange[],
  callers: readonly LexicalJavaCaller[],
  relevantTests: readonly { readonly file: string }[],
  sourceChanges: readonly SourceChange[],
): ChangeMap {
  const callerRelationships = uniqueCalls(
    callers.map((caller) => ({
      caller: `${caller.className}.${caller.symbolName}`,
      callee: `${caller.targetClassName}.${caller.targetSymbolName}`,
      file: caller.file,
      lineStart: caller.lineStart,
      confidence: "lexical" as const,
    })),
  );
  const calleeRelationships = javaChanges.flatMap((change) => {
    const dependencies = new Map(
      change.injectedDependencies.map((dependency) => [
        dependency.name,
        dependency.type,
      ]),
    );
    return change.directCalls
      .filter(
        (call) => call.receiver === undefined || !call.receiver.includes("("),
      )
      .map((call) => ({
        caller: symbolId(change),
        callee:
          call.receiver === undefined
            ? `${change.className}.${call.method}`
            : `${dependencies.get(call.receiver) ?? call.receiver}.${call.method}`,
        file: change.file,
        lineStart: change.lineStart,
        confidence: "lexical" as const,
      }));
  });
  const dependencies = javaChanges.flatMap((change) =>
    change.injectedDependencies.map((dependency) => ({
      owner: symbolId(change),
      ...dependency,
    })),
  );
  const sideEffects: ChangeMap["sideEffects"] = [];
  for (const change of javaChanges) {
    const owner = symbolId(change);
    for (const operation of change.repositoryOperations) {
      if (operation.kind === "other") continue;
      sideEffects.push({
        owner,
        kind:
          operation.kind === "read"
            ? "database_read"
            : operation.kind === "delete"
              ? "database_delete"
              : "database_write",
        detail: `${operation.repository}.${operation.method}`,
      });
    }
    for (const annotation of change.annotations) {
      const kind =
        annotation === "Cacheable"
          ? "cache_read"
          : annotation === "CacheEvict"
            ? "cache_evict"
            : ["CachePut", "Caching"].includes(annotation)
              ? "cache_write"
              : ["Async", "Scheduled"].includes(annotation)
                ? "background_execution"
                : undefined;
      if (kind !== undefined) {
        sideEffects.push({ owner, kind, detail: `@${annotation}` });
      }
    }
    const externalDependencies = new Map(
      change.injectedDependencies
        .filter((dependency) =>
          /(Client|Gateway|Template|Producer|Publisher)$/.test(dependency.type),
        )
        .map((dependency) => [dependency.name, dependency.type]),
    );
    for (const call of change.directCalls) {
      if (
        call.receiver !== undefined &&
        externalDependencies.has(call.receiver)
      ) {
        sideEffects.push({
          owner,
          kind: "external_call",
          detail: `${externalDependencies.get(call.receiver)}.${call.method}`,
        });
      }
      if (/^(publish|send|emit|dispatch)/i.test(call.method)) {
        sideEffects.push({
          owner,
          kind: "event_publish",
          detail: call.expression,
        });
      }
    }
  }

  const entryPoints = uniqueStrings([
    ...javaChanges
      .filter((change) =>
        ["RestController", "Controller"].includes(
          change.springStereotype ?? "",
        ),
      )
      .map(symbolId),
    ...callers
      .filter((caller) => caller.className.endsWith("Controller"))
      .map((caller) => `${caller.className}.${caller.symbolName}`),
  ]);
  const unknowns: string[] = [];
  if (callers.length === 0 && javaChanges.length > 0) {
    unknowns.push("No direct lexical caller was resolved for the changed symbol.");
  }
  if (relevantTests.length === 0 && javaChanges.length > 0) {
    unknowns.push("No evidence-linked Java test was found.");
  }
  if (javaChanges.some((change) => change.parserHasError)) {
    unknowns.push("At least one Java syntax tree is incomplete.");
  }
  if (javaChanges.length === 0 && sourceChanges.length > 0) {
    unknowns.push(
      "Universal hunk analysis captured exact staged evidence; callers, dependencies, and side effects were not resolved semantically.",
    );
  }
  if (relevantTests.length === 0 && sourceChanges.length > 0) {
    unknowns.push("No convention- or reference-matched test was found.");
  }
  for (const caller of callers) {
    if (!caller.sameClassInvocation) continue;
    const cacheTarget = javaChanges.find(
      (change) =>
        change.className === caller.targetClassName &&
        change.symbolName === caller.targetSymbolName &&
        change.annotations.some((annotation) =>
          ["Cacheable", "CacheEvict", "CachePut", "Caching"].includes(
            annotation,
          ),
        ),
    );
    if (cacheTarget === undefined) continue;
    unknowns.push(
      `Spring proxy uncertainty: ${caller.className}.${caller.symbolName} invokes ${symbolId(cacheTarget)} through same-class self-invocation; proxy-based caching may be bypassed unless proxying or weaving is configured differently.`,
    );
  }
  if (
    javaChanges.some((change) =>
      change.directCalls.some(
        (call) =>
          call.receiver !== undefined &&
          !call.receiver.includes("(") &&
          !change.injectedDependencies.some(
            (dependency) => dependency.name === call.receiver,
          ),
      ),
    )
  ) {
    unknowns.push(
      "Some lexical call receiver types could not be resolved without full Java semantics.",
    );
  }

  return {
    version: 1,
    entryPoints,
    callers: callerRelationships,
    callees: uniqueCalls(calleeRelationships),
    dependencies,
    sideEffects: sideEffects.filter(
      (effect, index, all) =>
        all.findIndex(
          (candidate) =>
            candidate.owner === effect.owner &&
            candidate.kind === effect.kind &&
            candidate.detail === effect.detail,
        ) === index,
    ),
    transactions: javaChanges
      .filter((change) => change.annotations.includes("Transactional"))
      .map(symbolId),
    cacheInteractions: javaChanges.flatMap((change) =>
      change.annotations
        .filter((annotation) =>
          ["Cacheable", "CacheEvict", "CachePut", "Caching"].includes(
            annotation,
          ),
        )
        .map((annotation) => `${symbolId(change)} @${annotation}`),
    ),
    configurationKeys: javaChanges.flatMap((change) =>
      change.configurationKeys.map((key) => `${symbolId(change)} → ${key}`),
    ),
    rollbackLocations: uniqueStrings([
      ...javaChanges.map(
        (change) => `${change.file}:${change.lineStart} ${symbolId(change)}`,
      ),
      ...sourceChanges
        .filter(
          (change) =>
            !javaChanges.some((javaChange) => javaChange.file === change.file),
        )
        .map(
          (change) =>
            `${change.file}:${change.lineStart}${change.symbol === undefined ? "" : ` ${change.symbol}`}`,
        ),
    ]),
    unknowns: uniqueStrings(unknowns),
  };
}

export async function analyzeStagedChanges(
  workingDirectory: string,
  options: { readonly environment?: GitEnvironment } = {},
): Promise<StagedAnalysisSnapshot> {
  const identity = await captureChangeIdentity(workingDirectory, options);
  const [changedFiles, repositoryPolicy, allIndexedFiles] = await Promise.all([
    listStagedFiles(identity.repositoryRoot, options.environment),
    loadRepositoryPolicy(identity.repositoryRoot, options),
    listIndexedFiles(identity.repositoryRoot, options.environment),
  ]);
  const analyzedFiles = changedFiles.filter(
    (file) => !isIgnoredRepositoryPath(file, repositoryPolicy.ignoredPaths),
  );
  const omissions: { file: string; reason: string }[] = changedFiles
    .filter(file => !analyzedFiles.includes(file) && !isNonBehavioralSupportPath(file))
    .map(file => ({ file, reason: "Excluded by repository privacy policy; separate this file from the reviewed Change Set." }));
  const stagedTextFiles = await Promise.all(analyzedFiles.map(async file => {
    const sides = await changedLineSides(identity.repositoryRoot, file, options.environment);
    const [source, beforeSource] = await Promise.all([
      allIndexedFiles.includes(file) ? readIndexedFile(identity.repositoryRoot, file, options.environment) : Promise.resolve(""),
      sides.before.length > 0 ? readTreeFile(identity.repositoryRoot, identity.baseCommitOid, file, options.environment) : Promise.resolve(""),
    ]);
    return { file, source, beforeSource, ranges: sides.after, beforeRanges: sides.before, deletionAnchors: sides.deletionAnchors,
      changeType: /^new file mode /m.test(sides.patch) ? "added" as const : /^deleted file mode /m.test(sides.patch) ? "deleted" as const : "modified" as const };
  }));
  const universalChanges = stagedTextFiles.flatMap(({ file, source, beforeSource, ranges, beforeRanges, deletionAnchors, changeType }) => [
    ...extractUniversalSourceChanges(file, source, ranges).map(change => ({ ...change, changeType })),
    ...extractUniversalSourceChanges(file, source, deletionAnchors).map(change => ({ ...change, changeType, contextOnly: true })),
    ...extractUniversalSourceChanges(file, beforeSource, beforeRanges).map(change => ({ ...change, changeType, revision: "before" as const })),
  ]);
  const javaChanges: JavaSymbolChange[] = [];
  for (const { file, source, ranges } of stagedTextFiles) {
    if (!file.endsWith(".java") || isNonBehavioralSupportPath(file)) continue;
    try {
      javaChanges.push(...await extractChangedJavaSymbols(file, source, ranges));
    } catch {
      // Parser failure must not erase the exact universal diff evidence.
    }
  }
  const structuredChanges: SourceChange[] = javaChanges.filter(change => !change.parserHasError).map(change => ({
    file: change.file, language: "java", symbol: symbolId(change), symbolKind: change.symbolKind,
    lineStart: change.lineStart, lineEnd: change.lineEnd, changedLines: change.changedLines,
    source: change.source, analyzer: "java", confidence: "syntactic",
    changeType: stagedTextFiles.find(file => file.file === change.file)?.changeType,
  }));
  const sourceChanges: SourceChange[] = [
    ...structuredChanges,
    ...universalChanges.filter(change => change.contextOnly || change.revision === "before" || !coversLineRanges(
      change.changedLines,
      structuredChanges.filter(symbol => symbol.file === change.file).map(symbol => ({ start: symbol.lineStart, end: symbol.lineEnd })),
    )),
  ];
  // Every non-excluded text hunk must be represented on BOTH sides of the diff.
  for (const file of stagedTextFiles) {
    if (isNonBehavioralSupportPath(file.file)) continue;
    if (file.ranges.length === 0 && file.beforeRanges.length === 0) {
      omissions.push({ file: file.file, reason: "No textual hunks: binary, mode-only, or empty-file changes need a separate review." });
      continue;
    }
    for (const revision of ["before", "after"] as const) {
      const required = revision === "before" ? file.beforeRanges : file.ranges;
      const available = sourceChanges.filter(change => change.file === file.file && (change.revision ?? "after") === revision)
        .map(change => ({ start: change.lineStart, end: change.lineEnd }));
      if (!coversLineRanges(required, available)) omissions.push({ file: file.file, reason: `Some ${revision} changed lines could not be captured as text.` });
    }
  }

  const indexedTests = (await listIndexedJavaTests(
    identity.repositoryRoot,
    options.environment,
  )).filter(
    (file) => !isIgnoredRepositoryPath(file, repositoryPolicy.ignoredPaths),
  );
  const indexedTestSources = await Promise.all(
    indexedTests.map(async (file) => ({
      file,
      source: await readIndexedFile(
        identity.repositoryRoot,
        file,
        options.environment,
      ),
    })),
  );
  const relevantTests = javaChanges.flatMap((change) => {
    const expectedTestName = `${change.className}Test.java`;
    return indexedTestSources
      .flatMap((candidate) => {
        if (posix.basename(candidate.file) === expectedTestName) {
          return [
            {
              file: candidate.file,
              relatedClass: change.className,
              reason: `Test class name matches ${change.className}.`,
            },
          ];
        }
        if (
          new RegExp(`\\b${change.className}\\b`).test(candidate.source) &&
          new RegExp(`\\b${change.symbolName}\\s*\\(`).test(candidate.source)
        ) {
          return [
            {
              file: candidate.file,
              relatedClass: change.className,
              reason: `Test directly references ${change.className}.${change.symbolName}.`,
            },
          ];
        }
        return [];
      })
      .slice(0, 3);
  });
  const indexedFiles = allIndexedFiles.filter(
    (file) => !isIgnoredRepositoryPath(file, repositoryPolicy.ignoredPaths),
  );
  const genericTestSources = await Promise.all(
    indexedFiles
      .filter(isLikelyTestFile)
      .filter((file) => !indexedTests.includes(file))
      .map(async (file) => ({
        file,
        source: await readIndexedFile(
          identity.repositoryRoot,
          file,
          options.environment,
        ),
      })),
  );
  const genericRelevantTests = discoverRelevantTests(
    sourceChanges.filter((change) => change.language !== "java"),
    genericTestSources,
  );
  const uniqueRelevantTests = [...relevantTests, ...genericRelevantTests].filter(
    (test, index, tests) =>
      tests.findIndex((candidate) => candidate.file === test.file) === index,
  );
  const indexedJavaFiles = (await listIndexedJavaFiles(
    identity.repositoryRoot,
    options.environment,
  ))
    .filter((file) => !indexedTests.includes(file))
    .filter(
      (file) => !isIgnoredRepositoryPath(file, repositoryPolicy.ignoredPaths),
    );
  const callers = (
    await Promise.all(
      indexedJavaFiles.map(async (file) =>
        extractLexicalJavaCallers(
          file,
          await readIndexedFile(
            identity.repositoryRoot,
            file,
            options.environment,
          ),
          javaChanges.map((change) => ({
            className: change.className,
            symbolName: change.symbolName,
          })),
        ),
      ),
    )
  ).flat();

  return StagedAnalysisSnapshotSchema.parse({
    version: 1,
    coverage: { version: 1, complete: omissions.length === 0, omissions },
    identity,
    changedFiles,
    javaChanges,
    sourceChanges,
    relevantTests: uniqueRelevantTests,
    changeMap: buildChangeMap(
      javaChanges,
      callers,
      uniqueRelevantTests,
      sourceChanges.filter(change => change.revision !== "before"),
    ),
    risk: assessRisk(
      changedFiles,
      javaChanges,
      sourceChanges,
      repositoryPolicy.enforcement.highRiskPaths,
    ),
  });
}
