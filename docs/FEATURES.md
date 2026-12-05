# Implemented features

- Canonical change identity from repository, base commit, and exact candidate tree.
- Private temporary-index construction of selected files or individual diff hunks. Unselected hunks—even in the same file—remain outside analysis and the final commit.
- Universal lexical and hunk-level candidate-diff analysis for text-based projects, including Python, TypeScript/JavaScript, Go, Rust, Ruby, PHP, and unknown text formats. This baseline does not claim whole-program semantic analysis.
- Optional Java/Spring enrichment for symbols, callers/callees, dependencies, repository operations, side effects, transactions, cache, configuration, tests, rollback locations, and explicit unknowns.
- A persisted, evidence-grounded Change Thesis covering problem, central behavior, runtime flow, invariant, risk, validation, and rollback before questions are generated.
- A concise persisted Change Brief showing the inferred goal, actual behavior, important areas, main risk, validation, and unresolved evidence. Optional stated goals are available through workspace-folder settings and the CLI environment.
- A Change Brief collapsed by default so the current review question remains the primary task.
- A provider-independent, secret-redacted Work Context core model for short goals, pasted requirements, local files, and future issue-provider adapters. Goal capture is available through `cruxcue.reviewGoal` and `CRUXCUE_REVIEW_GOAL`; richer source capture remains planned.
- Open-ended checks only: low-risk policy skip, one strong medium-risk explanation by default, and two or three high-risk explanations covering behavior, risk, validation, or recovery.
- Lightweight review language: one source concept per question, a 32-word question ceiling, and deterministic rejection of analyzer jargon or mechanical exam wording.
- Generated logs, coverage, build output, and test-run artifacts remain bound to the exact Change Set but cannot define a blocking review question.
- `.cruxcue.yml` and `.cruxcueignore` remain in the exact Change Set but are treated as tool controls, never as application behavior evidence.
- Hidden concept rubrics, paraphrase-friendly evaluation, and focused follow-ups for the concepts missing from an incomplete answer.
- Safe same-concept question rephrasing that preserves evidence, rubrics, drafts, attempts, and progress, with one-click restoration of the original wording.
- A saved **Show answer** aid that gives a concise evidence-grounded explanation when the developer is stuck, then asks for an own-words restatement without granting an automatic pass.
- Revealed answers use at most two short sentences; dense provider output falls back to a plain local concept explanation.
- Behavior findings drive selection by consequence and main-idea relevance. A separate model critique checks semantic support, answerability, alignment, and repetition. One repair is allowed; no generic blocking filler is created.
- Connected-component suggestions for large mixed Change Sets, with one-click switching to a smaller app/module/runtime/validation group.
- Three-level hints, full-explanation restatement, reasoned invalid-question reporting, and one same-area audited replacement per check.
- Signed receipts, expiration, policy binding, immediate reviewed-change invalidation, and repository-wide receipt and successful-answer history.
- Preserving pre-commit and pre-push hooks, including custom hook paths, Husky, worktrees, repair, and uninstall.
- Exact one-use commit and push bypasses with signed audit events.
- Deterministic outgoing-commit verification, rewritten-history detection, isolated re-verification worktrees, multi-ref/new-branch/deletion handling, and optional high-risk branch synthesis.
- Payload preview, secret redaction, `.gitignore`, `.cruxcueignore`, consent invalidation, local export/deletion, and no telemetry.
- Local learning evidence grouped into stable concepts with question/change drill-down, reset/adaptation/delete controls, and explicit evidence levels instead of inferred confidence percentages.
- Repository-local friction metrics for unlock time, reports/replacements, bypasses, and main-view completion; no telemetry.
- A focused VS Code prepared-review view: background analysis and question preparation, resumable drafts, automatic question-to-question progress, automatic receipt issuance, one persistent primary action, and technical detail on demand.

Return to the [project overview](../README.md).
