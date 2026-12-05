# CruxCue MVP Implementation Plan

Status: historical MVP plan; foundational milestones completed (2026-08-20)
Source reviewed at planning time: `CRUXCUE_PRODUCT_REQUIREMENTS.md` v0.2 (the source PRD is not currently included in this repository)
Implementation status: Milestones 0–5 are complete. The local acceptance suite, disposable Spring/Git hook workflow, build, VSIX creation, and packaging smoke pass; the cross-platform CI matrix is configured. The remote adapter now targets OpenRouter and defaults to a low-latency paid model; a live request remains a user-key-and-credit validation step, not unfinished deterministic implementation.

This document records the original foundational MVP and is not a claim that the current open-source release checklist is complete. Current product direction is tracked in `CHANGE_AWARENESS_IMPLEMENTATION_PLAN.md` and `UNIVERSAL_IMPLEMENTATION_PLAN.md`. Where the plans differ on question counts or daily UX, the change-awareness plan is authoritative.

## 1. Executive assessment

The PRD defines a credible product with a strong boundary between deterministic Git enforcement and AI-assisted understanding checks. The MVP is feasible as a TypeScript monorepo containing a shared core, CLI, VS Code extension, and Java/Spring analyzer.

The revised delivery order proves the full product loop immediately. The first vertical slice will analyze one real staged Spring Boot change, generate and evaluate a real AI Understanding Check, issue a signed receipt, block or unlock commit deterministically, and invalidate the receipt after a staged change. Breadth and hardening follow only after this workflow is useful in practice.

At the time this plan was written, the repository was empty and implementation was greenfield. The milestones below are retained as historical design context.

## 2. Retained design principles and PRD clarifications

### 2.1 Define one canonical change identity

Do not hash human-readable `git diff` output alone; output can vary with Git configuration and misses some index semantics. Define:

- `base_commit_oid`: current `HEAD`, or the empty-tree OID for an unborn branch.
- `index_tree_oid`: the exact tree represented by the Git index.
- `change_id`: SHA-256 over a versioned, canonical byte sequence containing repository ID, base commit OID, and index tree OID.
- `policy_hash`: a separate SHA-256 over the normalized enforcement-relevant policy.

This captures staged content, file modes, renames as their resulting tree state, symlinks, deletions, and submodule pointers while ignoring unstaged changes. A receipt matches only when both `change_id` and `policy_hash` match.

Acceptance rule: changing one staged byte, mode, path, submodule pointer, base commit, or relevant policy value invalidates the receipt; changing only an unstaged file does not.

### 2.2 Make the relationship between receipts and commits explicit

A successful staged receipt records the pair `(base_commit_oid, index_tree_oid)`. After commit, a normal commit can be matched deterministically because its first parent is the base and its tree is the verified index tree.

Rebases, squashes, amended commits, and conflict resolutions produce a new base/tree pair and therefore require re-verification. The push gate must never silently transfer a receipt to rewritten history. Milestone 4 should add a guided “verify outgoing commit” recovery flow rather than forcing users to reconstruct an index manually.

### 2.3 Specify bypass as a one-use authorization

`cruxcue bypass` should create a short-lived, one-use authorization tied to:

- repository ID;
- exact change ID or exact outgoing-commit-set hash;
- operation (`commit` or `push`);
- risk and policy hash;
- reason and acknowledgement;
- creation and expiry timestamps.

The relevant hook consumes the authorization. It is recorded as a bypass event and never creates a pass receipt. This prevents an old bypass from unlocking later work.

### 2.4 Separate low-risk auto-skip from verification

When deterministic policy declares a change non-blocking, create an auditable `PolicySkipEvent`, not a verification receipt. This keeps history truthful and makes Scenario 3 testable.

### 2.5 Tighten question validation

AI self-review is not enough for a blocking question. A blocking question must pass all of these gates:

1. JSON schema validation.
2. Evidence path, symbol, and line-range resolution against the captured snapshot.
3. Deterministic relevance check connecting the evidence to a changed hunk or extracted dependency.
4. Required-concept grounding check against the evidence package.
5. Ambiguity/generic-trivia review.
6. Confidence threshold; uncertain candidates become coaching-only.

The snapshot must retain the exact evidence text/hash used so later file edits cannot change the basis of evaluation.

### 2.6 Clarify remote-model consent

Before the first remote request per repository/provider, show a preview containing the provider, paths, approximate payload size, redactions, and whether content retention is controlled by the provider. Consent should be stored per repository and invalidated when the provider or privacy policy changes.

### 2.7 Narrow the initial supported environment

The first milestone should be developed and demonstrated on macOS, while all path/process/storage APIs remain portable and CI covers macOS, Linux, and Windows before MVP release. “Works on all three platforms” should be a release criterion, not a requirement for the first vertical slice.

### 2.8 Defer copied-answer detection

“Appears copied but shallow” is subjective, easy to frustrate users with, and not necessary to prove the gate. For MVP, use evidence-specific follow-up questions when an answer lacks required concepts; do not claim copied-answer detection.

### 2.9 Make test execution advisory in MVP

CruxCue should identify and recommend relevant tests, and ask how the change is validated. It should not run or require arbitrary project tests in the MVP. Test enforcement can be added later as an explicit policy with timeout and sandbox semantics.

## 3. Proposed technical decisions

These decisions are implemented.

| Area | Proposed choice | Reason |
|---|---|---|
| Repository | pnpm TypeScript monorepo | Shared types and logic with isolated packages and fast local development. |
| Runtime | Supported Node.js LTS baseline compatible with the chosen VS Code engine | One runtime for CLI and extension; exact version pinned during scaffold. |
| Initial packages | `core`, `cli`, `vscode-extension` | Keep Git, policy, storage, Java analysis, and AI orchestration as modules inside `core` until a real boundary justifies extraction. |
| Schemas | Runtime-validated JSON schemas with inferred TypeScript types | No model or config output reaches enforcement as unchecked data. |
| Java parsing | Tree-sitter Java grammar packaged as a local WASM asset | Structured parsing without requiring a JVM sidecar or native per-platform addon. Semantic resolution stays deliberately best-effort. |
| Local storage | Small versioned JSON records behind a storage interface | The vertical slice needs atomic write/rename and clear invalid-state handling. Locking, checksums, quarantine, and migration tooling follow after the workflow is proven. |
| Receipt signing | HMAC-SHA-256 via a `SigningKeyProvider` | Deterministic and fast. Prefer OS credential storage; permit a user-data key file with restrictive permissions and a visible diagnostic warning when no keychain adapter is available. |
| First AI adapter | Provider-neutral interface, one real provider, and one fake test provider | A real model must participate in the first vertical slice; the fake keeps tests repeatable. The initial provider is selected and recorded during Milestone 0. |
| UI | Minimal VS Code panel plus native commands/status bar first | The first slice optimizes for completing the workflow; richer Change Map presentation and question interactions follow. |
| Extension host | Node-based VS Code workspace extension | Git and repository analysis must run where the workspace is located, including remote SSH/container workspaces. `vscode.dev` support is outside the local-Git MVP. |
| Hooks | Small POSIX/sh and Windows-compatible launcher scripts that call the CLI | Hook bodies stay deterministic, inspectable, and provider-free. |
| Telemetry | None by default in MVP | Matches the privacy posture; local audit history is not telemetry. |

## 4. Architecture and dependency direction

```text
VS Code extension ─┐
                  ├── application services ── core models/schemas
CLI ──────────────┘          │                    │
                             ├── Git adapter       ├── policy engine
                             ├── Java analyzer     ├── storage interface
                             └── AI orchestrator   └── receipt verifier

Git hooks ──> CLI verify commands ──> Git + policy + local receipt store
                                      (no UI, parser, or remote model call)
```

The deterministic enforcement modules must not depend on the VS Code UI, Java analyzer, or a provider SDK. Interactive analysis may depend on deterministic core services, never the reverse.

## 5. Data and state locations

- Repository-owned configuration: `.cruxcue.yml`.
- Repository-owned ignore rules: `.cruxcueignore`.
- User-local state: platform-appropriate application data directory, keyed by a stable repository ID.
- Repository ID: hash of a locally generated repository UUID plus normalized Git common-directory identity; do not use a remote URL because it can contain credentials and can change.
- Hook backups/manifests: user-local state plus a small managed marker in installed hook fragments.
- Answers and learning history: local only.
- Corrupt records: moved to a quarantine directory, never silently deleted or accepted.

## 6. Revised delivery plan: prove the loop first

The sequencing principle is now: prove the complete product loop on one representative Spring Boot change before investing in breadth or exhaustive hardening.

### Milestone 0 — Thin scaffold and one real test change

Target: a short setup milestone, not an architecture project.

Tasks:

1. Create a three-package TypeScript workspace: `core`, `cli`, and `vscode-extension`.
2. Add only the build, unit-test, formatting, and extension-development commands required for the first slice.
3. Create one small Spring Boot sample containing a controller, service, repository, and service test.
4. Create one representative staged business-logic change in that sample.
5. Select one real AI provider and record only the required provider/configuration decision.
6. Define the minimal schemas for change identity, one free-text question, answer evaluation, and receipt.

Acceptance criteria:

- The three packages build and tests run with documented commands.
- The VS Code extension launches in an Extension Development Host.
- The sample change can be staged repeatedly in a disposable Git repository.
- A configured real provider can return one schema-valid test response without placing credentials in the repository.

### Milestone 1 — First end-to-end CruxCue vertical slice

Target: validate the product experience, not just the Git substrate.

Tasks:

1. Implement repository discovery and canonical `change_id` from base commit plus staged index tree.
2. Read the staged Java diff and extract only the changed class/method, enclosing Spring stereotype, nearby method body, and one relevant test when found.
3. Apply minimal deterministic risk rules: documentation-only is low/skip, Spring service logic is medium, and configured security/migration paths are high.
4. Build a small context payload, show exactly which source snippets will be sent, and require confirmation before the repository’s first remote request.
5. Generate one real, repository-grounded free-text Understanding Check with evidence and required concepts.
6. Validate the response schema and confirm evidence paths/ranges exist in the captured snapshot.
7. Present the Change Map summary, question, answer box, evaluation, and one hint level in a minimal VS Code panel.
8. Evaluate the answer through the provider against required concepts.
9. Issue a locally signed receipt for the exact change and policy after a pass, persisted through a minimal versioned atomic JSON write.
10. Implement `cruxcue verify-staged` as a deterministic, provider-free receipt check.
11. Install a minimal pre-commit integration that preserves an existing hook and blocks when the receipt is absent or invalid.
12. Watch for index changes and show `Receipt invalidated` in the extension.
13. Implement the approved one-use commit bypass in its minimal form.

Acceptance criteria:

- On the real Spring sample change, the extension shows a useful summary and one evidence-backed AI-generated question.
- An incomplete answer receives a bounded hint; a sufficient answer passes.
- Passing creates a signed receipt and the exact staged diff can be committed.
- Before passing, `git commit` is blocked with a recovery instruction.
- Staging one additional line invalidates the receipt immediately and blocks commit again.
- Unstaged-only edits do not invalidate the receipt.
- `verify-staged` never invokes the provider and normally finishes in under one second.
- The existing pre-commit hook still executes exactly once.
- A bypass is tied to the exact change, works once, and is not recorded as a pass.
- The complete workflow is demonstrated manually on a real Spring Boot repository, not only through mocks.

Product review gate:

- Pause after this milestone and assess question usefulness, context quality, friction, latency, trust, and whether the gate feels educational rather than punitive.
- Revise the product interaction before broadening the analyzer or hook machinery.

### Milestone 2 — Stabilize the proven commit workflow

Tasks:

1. Add `.cruxcue.yml`, enforcement-semantic policy hashing, expiration, ignored paths, and clear validation errors.
2. Harden receipt storage with atomic replacement, locking, checksums, quarantine, and format migrations.
3. Expand hook management for `core.hooksPath`, worktrees, idempotent repair, uninstall, restoration, and common hook managers.
4. Add `init`, `status`, `doctor`, `history`, `bypass`, and `uninstall-hooks` CLI behavior around the proven flow.
5. Expand Java/Spring extraction to injected dependencies, direct lexical calls, configuration keys, repository operations, and relevant tests.
6. Add deterministic risk precedence and reason codes.
7. Handle provider timeout, malformed output, parser failure, corrupt state, and consent changes with safe recovery.

Acceptance criteria:

- Policy changes invalidate receipts only when enforcement semantics change.
- Missing, expired, corrupt, replayed, or wrongly signed receipts block with a specific reason.
- Hook install, repair, and uninstall preserve unrelated behavior across standard and custom hook paths.
- `doctor` identifies the most common configuration, provider, signing, storage, and hook failures.
- Parser/provider failure never fabricates a blocking question or silently unlocks commit.

### Milestone 3 — Improve understanding quality and daily UX

Tasks:

1. Expand the Change Map to callers/callees, side effects, transactions, cache, configuration, tests, risks, and explicit unknowns.
2. Add the complete hint ladder, invalid-question reporting, coaching-only downgrade, and replacement generation.
3. Keep question counts proportional to risk under the newer change-awareness policy; add only the highest-value interaction types.
4. Add code navigation, staged/base comparison, status refresh, cancellation, accessibility, and configuration UI.
5. Complete `.gitignore`/`.cruxcueignore` filtering, secret redaction, payload preview, consent invalidation, and local data deletion.
6. Add high-risk failure and rollback coverage plus mandatory restatement after a full explanation.

Acceptance criteria:

- Medium- and high-risk checks satisfy the PRD coverage rules without generic trivia.
- Every blocking question has resolvable immutable evidence and a grounded rubric.
- Low-confidence questions cannot block.
- The workflow remains keyboard accessible and responsive during analysis.
- No source leaves the machine without current repository/provider consent.

### Milestone 4 — Push gate and rewritten-history recovery

Tasks:

1. Resolve outgoing commits from the pre-push protocol for the common single-branch push path first.
2. Match outgoing commits to exact verified base/tree pairs.
3. Detect rewritten or unverified commits and provide a guided re-verification flow.
4. Add exact, one-use push bypass authorization.
5. Add branch-level synthesis only for configured high-risk work.
6. Then cover merges, amend, rebase, squash, cherry-pick, force-push, multiple ref updates, new branches, and branch deletion.

Acceptance criteria:

- The common push path blocks an unverified outgoing commit and permits an exactly verified one.
- Rewritten history never inherits a receipt silently.
- Every block identifies the offending commit and recovery action.
- Pre-push execution is deterministic and never calls a model.
- Edge cases are added incrementally after the common path works.

### Milestone 5 — Learning Profile and release hardening

Tasks:

1. Add local event history and a Learning Profile based on stable concepts, explicit rubric evidence, attempts, hints, changes, and recency, with reset/disable/delete controls.
2. Add remaining question types only when user testing shows clear value.
3. Complete cross-platform packaging, performance profiling, accessibility testing, threat modeling, recovery documentation, retention, and export/deletion behavior.
4. Run all PRD acceptance scenarios against disposable real Git repositories and representative Spring changes.

Acceptance criteria:

- Learning adaptation never removes mandatory high-risk coverage.
- Local friction metrics expose unlock time, question reports/replacements, bypass rate, and main-view completion without telemetry.
- Release candidates pass macOS, Linux, and Windows packaging smoke tests.
- All functional and non-functional requirements are mapped to passing tests or explicitly deferred.
- All approved MVP acceptance scenarios pass end to end.

## 7. Progressive test strategy

The first vertical slice tests only the safety properties required to trust the demonstrated loop:

- exact base/tree change identity;
- changed staged content invalidates while unstaged content does not;
- receipt signature, repository binding, and policy binding;
- missing/invalid receipt blocks pre-commit without a model call;
- existing pre-commit behavior is preserved;
- malformed provider output cannot issue a receipt;
- one-use bypass cannot be replayed.

After the loop is validated, Milestones 2–5 progressively add:

- partial staging, binary files, renames, deletions, modes, symlinks, submodules, conflicts, and unborn branches;
- SHA-1/SHA-256 object formats, semantic policy normalization, expiry, corruption, concurrency, and interrupted writes;
- custom hook paths, hook managers, worktrees, uninstall, and repair;
- merge, amend, rebase, squash, cherry-pick, force-push, multiple refs, and deletion pushes;
- provider timeout, prompt injection in source comments, invalid evidence, secret redaction, ignored paths, and consent changes;
- Windows quoting, spaces, Unicode paths, packaging, and performance.

## 8. Security and privacy guardrails

- Treat all repository text as untrusted data, including instructions embedded in comments or documentation.
- Never interpolate filenames or user reasons into shell commands; use argument arrays.
- Never let model output choose commands, hook exit codes, paths outside allowed roots, or receipt validity.
- Hash and retain the evidence snapshot used for each blocking question.
- Redact secrets deterministically before provider invocation and show excluded paths.
- Keep API keys in provider/OS credential storage, never `.cruxcue.yml`.
- Use restrictive permissions for local state where supported and surface degraded protection in `doctor`.
- Make it explicit that local signing discourages casual tampering but is not remote enforcement.

## 9. Deferred from MVP

- Browser prompt capture.
- Team/server verification and branch protection.
- IntelliJ and non-Java language support.
- Whole-program or build-system-accurate Java symbol resolution.
- Automatic arbitrary test execution/enforcement.
- Voice, diagrams, gamification, weekly summaries, and copied-answer detection.
- Telemetry or cloud synchronization.
- Browser-only VS Code (`vscode.dev`) support; the MVP requires a Node extension host with Git access.

## 10. Approval gates

Approved in principle on 2026-08-19:

- deterministic enforcement separated from AI work;
- canonical staged-change identity;
- one-use bypass authorization;
- local-first privacy model;
- Java and Spring Boot focus.

Approved and selected during implementation:

1. Thin-scaffold → complete vertical-slice milestone order.
2. Three packages, one free-text question type, lightweight JSON state, the common commit path, and focused safety tests.
3. OpenRouter as the real provider, behind a provider-neutral boundary, using a low-latency paid model by default and strict privacy routing controls.

After approval, begin with Milestone 0, proceed directly into Milestone 1, and pause for the explicit product review gate before any hardening milestone.

## 11. Technical validation references

- Git documents `write-tree` as creating a tree object from the current index, which supports the proposed canonical staged-tree identity: <https://git-scm.com/docs/git-write-tree>.
- Git documents `core.hooksPath`, pre-commit bypass behavior, and the exact pre-push stdin protocol: <https://git-scm.com/docs/githooks>.
- Tree-sitter officially supports compiling parsers to WASM, and the maintained Java grammar is available under the Tree-sitter organization: <https://tree-sitter.github.io/tree-sitter/cli/build.html> and <https://github.com/tree-sitter/tree-sitter-java>.
- VS Code distinguishes local/remote Node extension hosts from browser hosts; CruxCue should run as a workspace extension where Git and repository contents are available: <https://code.visualstudio.com/api/advanced-topics/extension-host>.
