# MVP acceptance matrix

| Scenario / requirement | Status | Evidence |
|---|---|---|
| Medium-risk Spring map, one-question default/two-risk expansion, receipt, commit unlock | Pass | `staged-analysis.test.ts`, `question-provider.test.ts`, `answer-evaluator.test.ts`, `verification-receipt.test.ts` |
| Change Thesis covers problem, behavior, runtime flow, invariant, risk, validation, and rollback with exact captured evidence | Pass | `change-thesis.test.ts`, `openrouter-question-provider.test.ts` |
| Selected Change Set identity ignores unrelated edits, invalidates selected edits, and commits only verified files | Core pass; VS Code E2E pending | `working-tree-candidate.test.ts`; the VS Code command is implemented but does not yet have an automated extension-host test |
| Per-hunk Change Set analyzes and commits one selected region while leaving another hunk in the same file untouched | Core pass; VS Code E2E pending | `working-tree-candidate.test.ts`; region multi-select is implemented but not extension-host tested |
| Disconnected application modules produce actionable smaller Change Set suggestions | Core pass; VS Code E2E pending | `change-groups.test.ts`; Change Flight Recorder group actions are implementation evidence only |
| Every generated daily check uses open-ended explanations; legacy selection/ordering sets are rejected and regenerated | Pass | `question-provider.test.ts`, `check-preparation.ts` |
| Python staged hunk, function detection, pytest discovery, generic context, grounded question | Pass | `staged-analysis.test.ts`, `question-provider.test.ts`, `fixtures/python-sample` |
| VS Code candidate includes tracked, untracked, and deleted Changes without mutating the real index | Pass | `working-tree-candidate.test.ts` |
| Unstaged receipt matches the private commit index, ignores and preserves unrelated staged files, and rejects mixed staged/unstaged edits to one path | Pass | `working-tree-candidate.test.ts`, `receipt-status.test.ts` |
| CLI staged byte invalidates while an unstaged-only edit remains outside the CLI identity | Pass | `change-identity.test.ts`, `receipt-status.test.ts` |
| Low-risk documentation commit records a policy skip | Pass | `commit-gate.test.ts` |
| High-risk failure/rollback coverage and critical passes | Pass | `repository-policy.test.ts`, `question-provider.test.ts`, `verification-receipt.test.ts` |
| Incorrect answer, progressive hints, explanation, restatement | Pass | `answer-evaluator.test.ts` |
| One-use exact commit bypass and signed audit | Pass | `commit-bypass.test.ts`, `commit-gate.test.ts` |
| Existing/custom/Husky/worktree hooks preserved and restored | Pass | `pre-commit.test.ts`, `pre-push.test.ts` |
| Provider timeout/auth/quota/malformed output fails closed | Pass | `openrouter-question-provider.test.ts` |
| Push blocks unverified commits and accepts exact archived receipts | Pass | `push-gate.test.ts` |
| New branch, deletion, multiple refs, recovery, exact push bypass | Pass | `push-gate.test.ts`, `pre-push.test.ts` |
| Repository/provider consent persistence and privacy-policy invalidation | Pass | `repository-policy.test.ts`, `redaction.test.ts`, `remote-consent.test.ts` |
| Stable learning concepts, evidence drill-down data, reset/adaptation/delete controls | Pass | `local-data.test.ts`, `learning-profile.test.ts` |
| Local friction metrics without telemetry | Pass | `workflow-metrics.test.ts` |
| Atomic/checksummed/locked/quarantined storage | Pass | `versioned-json-store.test.ts` |
| VS Code remains disabled for untrusted workspaces with a localized explanation | Pass | Extension manifest declaration and `package-smoke.mjs` |
| macOS/Linux/Windows build and packaging smoke | CI configured | `.github/workflows/ci.yml`, `scripts/package-smoke.mjs` |
| Disposable Spring repository: analysis, commit block, exact commit bypass, policy skip, push block, exact push bypass | Pass | Manual local acceptance run on 2026-08-20; deterministic behavior is covered by the listed automated gate tests |
| Unsupported text-based language falls back to immutable hunk evidence instead of low-risk skip | Pass | `universal-analyzer.ts`, `staged-analysis.test.ts`, `question-provider.test.ts` |
| Real OpenRouter manual request | Pending user key and credits | Run with a funded OpenRouter key after installing the updated extension. The default `openai/gpt-5.6-terra` route uses paid credits; deterministic acceptance is unaffected. |
| Codex structured provider adapter | Deterministic pass; live pending | `codex-question-provider.test.ts` verifies schema transport, grounded evidence, and malformed-output failure; a live signed-in request remains an explicit local acceptance step. |
| Successful questions and answers remain viewable after the active check changes | Pass | `understanding-evidence.test.ts` verifies exact-change binding, append-only repository storage, and tamper detection; CLI and VS Code history render the archive. |

The local suite makes no live provider calls. “Core pass” does not imply an automated VS Code extension-host or webview acceptance test.
