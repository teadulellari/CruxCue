# Repository configuration

The VS Code workflow reads `.cruxcue.yml` from its private unstaged Change Set candidate; CLI and hook commands read it from the prepared index. Files under Staged Changes are ignored until unstaged. Unknown fields and invalid values fail closed.

```yaml
version: 1
enforcement:
  receiptTtlMinutes: 1440
  requiredBlockingQuestions: 1
  requireAllBlockingQuestionsPassed: true
  requireCriticalQuestionsPassed: true
questions:
  lowRisk: 0
  mediumRisk: 1
  highRisk: 2
risk:
  highRiskPaths:
    - "**/security/**"
    - "**/auth/**"
    - "**/payment/**"
    - "**/migrations/**"
privacy:
  ignoredPaths:
    - "**/target/**"
    - "**/.venv/**"
    - "**/node_modules/**"
    - "src/generated/**"
pushGate:
  enabled: true
  requireBranchSummaryForHighRisk: false
```

Low risk skips the gate or offers optional coaching. Medium risk normally requires one strong open explanation and can be configured for two when the Change Set has separate ownership areas. High risk requires two or three open explanations covering behavior, risk, and validation or recovery. Selection and ordering questions are not presented in the daily workflow; older saved sets containing them are regenerated. If evidence confidence is below the blocking threshold, that question becomes optional coaching and CruxCue seeks another thesis ownership area instead. Passing one question never regenerates the set. Optional coaching never counts toward required progress or critical-question enforcement. One equivalent, same-area replacement is allowed per saved check and recorded locally.

Low-confidence or unsupported questions are rejected. CruxCue allows one quality repair, then reports the limitation without creating generic blocking questions. Repository policy minimums still apply; an incomplete question set cannot produce a receipt.

Remote approval is remembered in the repository's Git metadata and scoped to the repository, provider, and privacy/redaction policy. Ordinary code changes, payload differences, and extension upgrades do not request approval again. Changing the provider or repository privacy policy does; normal later checks show only a compact scan summary with the full manifest available on demand.

In VS Code, analysis, secret scanning, context preparation, and question generation run after the Change Set settles. Questions, draft answers, pass state, and their exact Change Set version are saved locally. The daily view opens directly on the current question; deeper analysis, payload, learning, and receipt identifiers remain under **Technical details**.

Learning evidence is grouped into stable concepts and exposes the questions, misses, changes, dates, and reasons behind each level. Concept reset, adaptation disable/enable, and full-profile deletion are repository-local controls. `CruxCue: Show Verification History` includes local-only median unlock time, report/replacement rate, bypass rate, and main-view completion rate; no telemetry is sent.

Paths use repository-relative forward-slash globs. Absolute paths and `..` are rejected. `.gitignore` and `.cruxcueignore` are also applied; the latter supports comments and ordered negation rules. `.env` variants are ignored by default.

Changing enforcement, question, risk, or push-gate semantics changes the policy hash and invalidates existing receipts and bypasses. Changing privacy ignores invalidates remote consent but does not falsify a previously signed enforcement policy.

## AI providers

New checks use `cruxcue.aiProvider`, which can be `openrouter` or `codex`. Existing checks remain bound to the provider and model route recorded in their captured context. Open the gear in the CruxCue panel, or run **CruxCue: Configure AI Provider**, to use the dedicated AI settings page. The normal view selects a connection and manages its status; model, fallback, executable, and timeout controls stay under **Advanced settings**.

The shared timeout is `cruxcue.providerTimeoutMs` (60 seconds by default, at most 300 seconds). `cruxcue.openrouterTimeoutMs` is retained only as a compatibility fallback.

### OpenRouter

The CLI reads `OPENROUTER_API_KEY` and optionally `CRUXCUE_OPENROUTER_MODEL`. The VS Code extension stores the key in SecretStorage through the AI settings page or `CruxCue: Set OpenRouter API Key` and reads the model from `cruxcue.openrouterModel`.

Automatic fallback is enabled by default in VS Code. OpenRouter tries `openai/gpt-5.6-terra`, then `openai/gpt-5.6-luna`, then `openrouter/free`. The ordered route is recorded with the saved check, duplicate entries are removed, and at most three fallback models are sent. Fallback stays inside OpenRouter and never changes to local Codex automatically. Disable `cruxcue.automaticFallback` or edit `cruxcue.openrouterFallbackModels` under **Advanced settings** to use a custom route.

The default model is the paid `openai/gpt-5.6-terra` route and therefore requires OpenRouter credits. CruxCue prioritizes the lowest-latency compatible endpoint and uses OpenRouter's OpenAI-compatible Chat Completions API with strict JSON Schema, `data_collection=deny`, and `require_parameters=true`. Account-level OpenRouter privacy controls remain in force. If Zero Data Retention is enabled there, OpenRouter will fail closed when no compatible endpoint is available.

### Codex

Set `CRUXCUE_AI_PROVIDER=codex` for the CLI or select `codex` in VS Code settings. The CLI optionally reads `CRUXCUE_CODEX_MODEL` and `CRUXCUE_CODEX_PATH`; `CRUXCUE_AI_MODEL` overrides the provider-specific model. VS Code reads `cruxcue.codexModel` and `cruxcue.codexExecutablePath`.

Codex must already be installed and signed in (`codex login`). CruxCue does not access Codex credentials. Each request runs through `codex exec` in an empty temporary directory with an ephemeral session, read-only sandbox, no command approvals, ignored user configuration and repository rules, and a strict JSON output schema. The temporary schema and result files are deleted after each request.

Codex account/subscription access is distinct from direct OpenAI API access. CruxCue does not present a ChatGPT subscription as an API key or silently fall back between the two billing paths.

## Successful answer history

Completed Understanding Checks archive their successful questions and submitted answers under the repository's private Git metadata. Records are signed and bound to the exact Change ID and question-set ID; branch names are descriptive rather than the storage key. Use `cruxcue history`, **CruxCue: Show Verification History**, `cruxcue export-data`, or `cruxcue delete-data --confirm-delete` to view, export, or remove this data. Answer history is not added to commits.

## Evidence coverage

Understanding Checks include before and after text for the selected changes. Deleted files are captured from the base revision; candidate content comes from the selected Git index. Large changed regions are split into windows without dropping changed lines.

Preparation stops if a selected behavior-relevant file is privacy-excluded, has no textual hunks (for example binary or mode-only changes), or the complete serialized context exceeds 256,000 bytes. Select a smaller Change Set or review those files separately; CruxCue cannot issue a complete-review receipt for the omitted evidence. Supporting caller and test context remains bounded, with limitations recorded in the context package. Complete diff coverage does not mean whole-program analysis or guarantee that generated questions are useful.

Version 0.4.19 requires a fresh review for receipts created before evidence coverage was recorded.

## Behavior-based questions (0.4.20)

Set `cruxcue.reviewGoal` for the workspace folder to optionally supply the current objective (up to 1,000 characters). CLI users can set `CRUXCUE_REVIEW_GOAL` for both `prepare-check` and `generate-question`. Goals are redacted, sent as stated intent, and included when deciding whether saved questions can be reused. Update or clear the goal for the next task.

Questions are selected from concrete behavior findings, then assessed for semantic support, importance, answerability, alignment, and repetition. One repair attempt is allowed. Insufficient supported findings or failed quality assessment stops preparation without creating a new review. Repository question minimums are not silently reduced.

See [the implementation plan](QUESTION_QUALITY_PLAN.md) and [the evaluation protocol](QUESTION_QUALITY_TESTING.md). The critique is another model judgment, not proof of correctness.

## Preparation speed and limits (0.4.23)

`cruxcue.preparationQuietPeriodMs` defaults to 5,000 ms. Saved edits restart this settling window; Git metadata notifications do not keep postponing it. An edit during preparation cancels the superseded run, while an unchanged snapshot can load its prepared questions immediately.

`cruxcue.preparationTimeoutMs` defaults to 90,000 ms for the complete VS Code preparation, including repairs. Stop preparation cancels the active provider request. A timeout or failed quality check stops automatic attempts until explicit retry; completed checkpoints are retained. The CLI uses `CRUXCUE_PREPARATION_TIMEOUT_MS` (90,000 by default) for its AI preparation phase.

The worktree-local `.git/cruxcue/preparation-cache.json` retains at most three snapshots. Cache identity includes the entire redacted context, provider/model, goal, policy, question count, and pipeline/question versions. Identical approved context needs no new AI calls. Changed context gets fresh analysis/ranking and a whole-change semantic critique; unchanged source-backed questions may be reused as drafts, never as transferred approvals. Policy, goal, model, or cited-source changes invalidate the relevant reuse. Export/delete-local-data operations include the cache.

The panel shows the current preparation stage and elapsed time. **Output → CruxCue preparation** records total and per-stage durations, cache hits, and reuse counts. These are local diagnostics, not remote telemetry. First-time large changes may still take around a minute with Codex; background preparation and reuse avoid repeating that wait for unchanged work.
