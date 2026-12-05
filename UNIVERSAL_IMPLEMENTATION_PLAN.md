# CruxCue Universal Analyzer Implementation Plan

Status: universal fallback implemented; adapter architecture incomplete
Date: 2026-08-24
Goal: make CruxCue useful for any text-based codebase while preserving richer analysis for languages and frameworks that have an available analysis path.

## Current implementation status

- Implemented: universal text hunk capture, lexical regions, language labels, generic test discovery, bounded evidence, medium-risk fallback, grounded questions, receipts, and Git gates.
- Implemented without the target abstraction: Java/Spring enrichment is integrated directly into staged analysis.
- Partial: generic risk, prompting, UI presentation, diagnostics, compatibility coverage, and breadth validation.
- Not implemented: the adapter interface and registry, `AnalysisSnapshotV2`, migration away from `javaChanges`, optional/lazy parser assets, adapter configuration, and the complete fixture matrix.

The architecture and phases below describe the target. A phase is complete only when its stated exit criteria are met.

## 1. Decision

CruxCue should become language- and framework-agnostic.

AI-based question generation and answer evaluation remove the need to encode every framework concept in the evaluator. They do not remove the need for deterministic local analysis. CruxCue must still determine exactly what is staged, select bounded evidence, validate every cited path and line range, apply repository policy, redact secrets, and keep commit and push enforcement provider-free.

The target architecture is therefore:

```text
staged Git snapshot
        |
        v
universal diff analyzer -----> optional language/framework adapters
        |                                   |
        +---------------+-------------------+
                        v
              normalized Change Map
                        |
              bounded evidence package
                        |
                        v
            AI questions and evaluation
                        |
                        v
        deterministic signed receipt and Git gates
```

Every repository receives a useful baseline from the staged diff. Adapters add symbol, dependency, caller, side-effect, and test information when available. Unsupported languages must degrade to hunk-level evidence, never to an automatic low-risk skip.

## 2. Product behavior

### Universal baseline

For any text file, CruxCue will:

- identify added, modified, renamed, and deleted staged files;
- capture changed hunks with immutable content hashes and base/staged line ranges;
- infer a display language from extension or filename without treating it as trusted semantics;
- include nearby context within strict file, line, and byte budgets;
- discover likely tests using repository layout, filenames, manifests, and lexical references;
- produce a generic Change Map containing changed regions, likely components, tests, configuration, and explicit unknowns;
- let the AI generate evidence-grounded questions and evaluate the answers;
- validate AI evidence references locally before any question can block;
- issue the same exact-change, policy-bound receipt used today.

### Target adapter-enhanced behavior

An adapter may add structured symbols, calls, dependencies, entry points, side effects, framework semantics, and higher-confidence test links. Today Java/Spring enrichment is directly integrated; moving it behind the first adapter remains planned work.

### Failure behavior

- Unknown source code is medium risk by default when it contains behavioral edits.
- Documentation-only changes may remain low risk through deterministic file classification.
- Binary or oversized changes show explicit limited-analysis warnings and follow policy; they never receive a fabricated understanding check.
- A failed optional adapter falls back to universal hunk analysis. A failure of the universal snapshot/evidence layer fails closed.
- The AI may recommend risk, but only deterministic policy decides the required number of blocking questions.

## 3. Target core contracts

Replace Java-specific snapshot fields with versioned generic contracts.

```ts
interface AnalysisAdapter {
  id: string;
  supports(file: StagedFile): boolean;
  analyze(input: AdapterInput): Promise<AdapterResult>;
}

interface ChangedRegion {
  file: string;
  language?: string;
  symbol?: string;
  symbolKind?: string;
  baseRange?: LineRange;
  stagedRange?: LineRange;
  changedRanges: LineRange[];
  content: string;
  contentHash: string;
  confidence: "exact" | "syntactic" | "lexical" | "heuristic";
  adapterId: string;
}

interface AnalysisSnapshotV2 {
  version: 2;
  identity: ChangeIdentity;
  files: StagedFile[];
  regions: ChangedRegion[];
  relevantTests: RelevantTest[];
  changeMap: ChangeMapV2;
  capabilities: AnalysisCapability[];
  diagnostics: AnalysisDiagnostic[];
  risk: RiskAssessment;
}
```

`ChangeMapV2` should keep useful concepts such as callers, callees, dependencies, side effects, configuration, tests, rollback locations, and unknowns, but use generic strings and extensible semantic tags. Java-only fields such as `className`, `classKind`, `springStereotype`, `injectedDependencies`, and `repositoryOperations` move into adapter output or normalized generic fields.

Persisted active checks need a schema migration from snapshot/context version 1 to version 2. Existing signed receipts do not need migration because receipt validity depends on the canonical Git identity and policy hash, not the analyzer schema. In-progress version 1 checks may either be read through a compatibility adapter or invalidated once with a clear regeneration message.

## 4. Delivery phases

### Phase 0 — Characterize and freeze current behavior (partial)

Tasks:

1. Add golden tests for the current Spring fixture covering risk, Change Map, context payload, questions, receipts, and UI output.
2. Record performance and payload-size baselines.
3. Mark the current version 1 snapshot and context schemas as compatibility contracts.
4. Confirm that receipt verification, commit gates, push gates, bypasses, storage, privacy, and provider interfaces have no Java dependency.

Exit criteria:

- Existing Spring behavior is protected by tests before contracts are renamed.
- The framework-neutral enforcement boundary is explicitly documented.

### Phase 1 — Build the universal staged-diff analyzer (implemented baseline)

Tasks:

1. Generalize `staged-files.ts` to enumerate all staged file statuses and read base/staged content safely.
2. Add binary detection, maximum file/hunk/payload limits, rename and deletion handling, and deterministic truncation diagnostics.
3. Create hunk-level `ChangedRegion` records with exact evidence hashes.
4. Add a language detector based on filename/extension plus an `unknown` fallback.
5. Add generic test discovery from common directory/name patterns and project manifests without requiring a specific language.
6. Build a baseline Change Map from changed regions and explicit unknowns.
7. Change unsupported behavioral source from low risk to medium risk.

Exit criteria:

- A repository containing an arbitrary text-based language can generate a bounded, hashed context package and at least one valid question.
- Documentation-only, binary, deleted, renamed, oversized, and syntax-invalid inputs have explicit tested behavior.

### Phase 2 — Introduce adapter interfaces and migrate Java/Spring (not started)

Tasks:

1. Add an adapter registry and deterministic adapter selection.
2. Move `java-parser.ts` behind a `java` adapter.
3. Split Spring enrichments into either a `spring` enhancer layered on Java or tagged Java-adapter capabilities.
4. Normalize Java output into `ChangedRegion` and `ChangeMapV2` rather than exposing `javaChanges` to the workflow.
5. Make Tree-sitter Java assets lazy/optional so the extension can run without loading them for unrelated repositories.
6. Preserve current Java/Spring quality through parity tests.

Exit criteria:

- Java/Spring results remain at least as rich as today.
- Removing or failing the Java adapter still produces a universal analysis.
- No AI, UI, receipt, or gate module imports a Java-specific type.

### Phase 3 — Generalize risk and policy (partial)

Tasks:

1. Replace `java_behavior` and `spring_behavior` with generic reason codes such as `behavioral_source_change` and adapter-supplied semantic tags.
2. Keep universal deterministic rules for documentation, high-risk paths, infrastructure, secrets/security-sensitive files, migrations, binaries, and analysis limitations.
3. Allow adapters to emit risk signals with evidence and confidence; resolve them through a central precedence table.
4. Extend `.cruxcue.yml` with optional language/framework overrides, generated-code paths, test patterns, and risk-tag mappings.
5. Keep AI risk suggestions advisory and visible, never authoritative for gate enforcement.

Exit criteria:

- The same policy model works without knowing the language.
- Risk cannot silently drop because an adapter is absent or fails.
- Policy hashing includes all new enforcement semantics.

### Phase 4 — Generalize evidence, prompting, and evaluation (partial)

Tasks:

1. Build context from generic changed regions rather than Java symbols.
2. Replace `changed_symbol` with evidence kinds such as `changed_region`, `related_symbol`, `caller`, `test`, `configuration`, and `manifest`.
3. Update prompts to use declared capabilities and unknowns and to avoid assuming object-oriented or Spring concepts.
4. Remove Java filename matching and Spring-proxy validation from the generic question validator; expose specialized constraints through adapter-provided validation rules or semantic tags.
5. Preserve deterministic schema, focus, confidence, required-concept, and evidence-range validation.
6. Evaluate answers against the captured evidence package only, with repository text explicitly treated as untrusted prompt content.

Exit criteria:

- The provider can generate and evaluate grounded checks for several unrelated languages using one generic prompt contract.
- Every blocking question still cites immutable staged evidence.
- Prompt-injection and fabricated-evidence tests pass across file types.

### Phase 5 — Update CLI, VS Code, packaging, and copy (partial)

Tasks:

1. Replace `javaChanges` UI rendering with generic changed-region cards and capability badges.
2. Use language-aware syntax labels when known and plain text otherwise.
3. Show `Universal analysis` or adapter names, confidence, truncation, and unknowns without presenting heuristics as certainty.
4. Remove Java/Spring-only empty states, help text, onboarding, README claims, and configuration examples.
5. Package parser assets per installed adapter and load them only when selected.
6. Add diagnostics to `doctor` for adapter availability and fallback status.

Exit criteria:

- Onboarding promises universal support accurately.
- A non-Java project can complete the full extension and CLI workflow without Java assets being required at runtime.

### Phase 6 — Validate breadth before adding more deep adapters (partial)

Use small disposable fixtures for at least:

- TypeScript/React or Node;
- Python;
- Go;
- Java/Spring Boot regression;
- a mixed-language repository;
- configuration/infrastructure-only changes;
- an unknown extension containing text;
- binary and oversized changes.

For each fixture, test analysis, evidence validation, question generation with a fake provider, answer evaluation, receipt issuance, invalidation, commit gate, and push gate. Run one live-provider qualitative review per representative language, but keep CI deterministic.

Exit criteria:

- All fixtures complete the same end-to-end workflow.
- Java/Spring has no regression.
- Unknown languages receive safe, useful hunk-level checks.
- Cross-platform build, tests, VSIX packaging, and smoke tests pass.

## 5. Recommended implementation order by file area

1. `packages/core/src/domain/schemas.ts`: add version 2 generic analysis/evidence contracts and compatibility parsing.
2. `packages/core/src/git/staged-files.ts`: general file status and base/staged hunk capture.
3. `packages/core/src/analyzer/`: add `universal-analyzer.ts`, `adapter.ts`, and `adapter-registry.ts`; move Java behind an adapter.
4. `packages/core/src/analyzer/staged-analysis.ts`: make it the framework-neutral orchestrator.
5. `packages/core/src/ai/context-package.ts`: consume regions and capabilities.
6. `packages/core/src/ai/question-provider.ts` and `openrouter-question-provider.ts`: remove Java/Spring assumptions and preserve evidence constraints.
7. `packages/core/src/receipt/repository-policy.ts`: add generic risk and adapter configuration with policy-hash coverage.
8. `packages/cli/src/index.ts` and `packages/vscode-extension/src/workflow-panel.ts`: render generic analysis.
9. `packages/vscode-extension/build.mjs` and package manifests: optional/lazy adapter assets.
10. Fixtures, acceptance matrix, configuration, threat model, README, and packaging tests.

## 6. Scope boundaries

The first universal release should not promise full semantic analysis for every language. It should promise:

- universal staged-diff support for text files;
- exact, immutable evidence;
- safe AI-generated and AI-evaluated understanding checks;
- deterministic local enforcement;
- richer results when an adapter is available;
- honest diagnostics and explicit unknowns otherwise.

Do not begin by adding many Tree-sitter grammars. First prove the universal fallback with three non-Java fixtures, then prioritize deep adapters from real usage. Likely follow-on adapters are TypeScript/JavaScript and Python, but they are enhancements rather than prerequisites for calling the product universal.

## 7. Definition of done

CruxCue is universal when a developer can stage a behavioral text change in an unsupported language, receive a bounded evidence-grounded Understanding Check, demonstrate understanding, obtain an exact signed receipt, and pass the deterministic Git gates—while Java/Spring users retain the richer Change Map they have today.
