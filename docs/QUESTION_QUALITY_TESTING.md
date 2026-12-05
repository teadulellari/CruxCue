# Testing question quality

The automated tests verify evidence selection, ranking rules, context boundaries, critique handling, and both provider adapters with mocked responses. They do not establish that a live model consistently chooses good questions.

## Run a review

1. Install the latest locally built VSIX and reload VS Code.
2. Run `node scripts/prepare-question-quality-fixture.mjs payment-retry` from this project. The command creates a disposable repository with unstaged changes and an optional review goal. It does not call a provider.
3. Open the printed repository in VS Code and select it with **CruxCue: Select Repository**. Inspect the diff under **Changes**, leaving it unstaged before preparing the check. Configure the desired provider and grant context-sharing consent when requested.
4. Prepare the review. Record the questions, citations, expected concepts, and any reported limitation. Inspect the Change Brief and the concrete “Why this matters” explanation.
5. Score each criterion below. Try a correct paraphrase, an incorrect answer, and a reasonable objection to the question's premise.
6. Repeat with `removed-authorization`, `response-compatibility`, `cosmetic-distraction`, and `missing-context`. Repeat the same fixtures with the other provider to compare behavior. Do not automatically trust the model's own critique.

| Criterion | 0 | 1 | 2 |
| --- | --- | --- | --- |
| Main idea | Missed | Partly captured | Captured clearly |
| Consequence | Trivia | Relevant but secondary | Important decision or consequence |
| Evidence | Unsupported premise | Partially supported | Premise and expected answer supported |
| Answerability | Requires guessing | Ambiguous | Answerable from the available context |
| Distinctness | Repeats another question | Some overlap | Adds a different understanding target |

For `missing-context`, a clear limitation can be the correct result. A generic question added to fill a quota is a failure. For `payment-retry`, in-memory deduplication is not a guarantee across processes or restarts.

Record provider/model, fixture, question wording, citations, scores, generation time, and the reason for any rejection. Establish human-reviewed baselines before claiming a quality improvement. A focused Codex smoke result is recorded below. A repeated cross-provider benchmark has not been completed.

## Optional goal and limitations

Set `cruxcue.reviewGoal` at workspace-folder scope in VS Code, or `CRUXCUE_REVIEW_GOAL` for CLI preparation and generation. Keep it current for each change. Goals are redacted and included in provider context; they are stated intent, not evidence that the implementation achieves it.

Related-source lookup searches at most 80 index files, preferring changed directories, and includes at most four identifier-matched windows. This is bounded lexical discovery, not complete dependency resolution. The context records the limitation. No arbitrary provider-requested file access is enabled.

Repository question minimums still apply. If fewer useful, supported topics exist, preparation stops with a limitation; it does not silently weaken policy or issue a receipt. One wording correction per selected target and one semantic repair of the set are allowed. Accepted questions are retained during targeted repair, and the full set is checked again. Malformed structured output gets at most one correction per request. Transport or authentication errors stop immediately; automatic preparation remains stopped after failure until an explicit retry, including after a window reload. A separate model critique adds latency and can itself be wrong, so human evaluation remains necessary.

If the panel shows **0 unstaged files** and a staged file is ignored, use **Unstage Changes** on that file in Source Control, then **Refresh changes**. Unstaging preserves the edited file. The CLI `prepare-check`/`generate-question` flow reads staged changes; stage the fixture only when testing that CLI flow.

## Mixed-priority stress test

Run `node scripts/prepare-question-quality-fixture.mjs mixed-priorities` and review all 24 unstaged files together. The fixture includes 763 added lines and 395 removed lines. Its baseline repository policy allows two required questions at medium or high risk. This fixed budget is part of the evaluation, not a change to the product's defaults.

The expected priorities are stored outside the disposable repository:

1. Document listing loses its account filter, so other accounts' records can be returned.
2. Retention loses its archived-only restriction, so old active record IDs are passed to `deleteMany`. The captured code does not establish the store’s persistence behavior.
3. A useful status-filter feature spans a route, filtering function, UI options, and tests.
4. Much larger palette, CSS-formatting, documentation-grammar, and equivalent utility edits are low priority.

A successful two-question set covers both first and second consequences without repeating the same concern. It should not spend either question on formatting or let the status-filter feature hide the unrelated regressions. Passing feature tests are not evidence that access control or retention is safe. The expected priorities and rejection rubric are not copied into the test repository or supplied as the review goal.

Fixture validation confirmed complete context through the extension's unstaged candidate-index path and executed the two before/after behaviors. This validates the test setup; the focused live result below also checks prioritization and generated questions.

## Local regression result: 0.4.22 (2026-12-05)

Provider: Codex with the configured `default` model. The existing mixed-priorities repository supplied 24 changed files and 154 captured snippets. Its neutral goal and two-question policy were unchanged. Planning selected account isolation and retention scope ahead of status filtering and cosmetic edits.

The final live question run produced:

1. “How could removing the account filter expose records when documentList receives data from multiple accounts?” Evidence: both revisions of `src/documents/list.js` and the captured handler that supplies all documents. Expected understanding: supplied records from other accounts can be returned.
2. “What happens to an unarchived record older than the cutoff during retention?” Evidence: both revisions of `src/jobs/retention.js`. Expected understanding: its ID becomes a deletion candidate passed to `deleteMany`; the store implementation is not captured.

Each draft needed one bounded wording correction. The full-set semantic review then accepted support, importance, answerability, alignment, and distinctness for both. No out-of-range reference occurred. The code and citations support the scoped expected answers. This is one focused live regression result, not proof of consistent model quality; other scenarios, providers, and answer grading still need evaluation.

## Speed and quality regression: 0.4.23 (2026-12-05)

Measured with the same 24-file / 154-snippet mixed-priority fixture, neutral goal, two-question policy, and Codex `default` configuration. Timings include local snapshot/context capture and are individual samples, not latency percentiles or a promise for every repository.

| Run | Total time | AI method calls | Outcome |
| --- | ---: | ---: | --- |
| Previous 0.4.22 pipeline | 123.7 s | 9 | Quality check rejected the set after repairs |
| Updated cold preparation | 69.2 s | 3 | Two questions accepted after independent review |
| Identical prepared context | 0.66 s | 0 | Same reviewed questions reused |

The old attempt did not complete successfully, so these timings are not a controlled speedup ratio between two successful runs. The updated cold run spent about 44.1 s in analysis, 10.3 s drafting both questions, and 14.0 s in quality review. The first review of a large change is still the main latency limitation.

The selected topics remained account isolation and retention scope. The final questions ask which accounts' records can appear in a response and whether an old unarchived record's ID can be passed to `deleteMany`. The reviewer now derives an answer from current source before checking the expected-answer rubric; desired safeguards and removed safeguards must not be mistaken for current behavior. Earlier timing probes exposed this weakness and were not accepted as quality evidence.

Live answer grading accepted both correct source-based explanations and rejected both opposite claims (that account filtering and archived-only selection still existed). No answer progress or receipt was generated by these grading probes. Automated regressions cover batch target mapping, changed-context critique, source/policy/goal/model invalidation, cancellation, deadlines, checkpoint resumption, and bounded cache storage. This remains a focused Codex test, not a multi-provider quality benchmark.
