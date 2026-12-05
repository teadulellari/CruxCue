# Behavior-first question quality

## Objective

Ask a small number of evidence-backed questions about the central behavior and consequential decisions in the selected change. Do not confuse code coverage, model confidence, or a passing answer with proof of correctness.

## Implementation sequence

1. Replace keyword-based snippet ranking with structured behavior findings. Each finding records before/after behavior, consequence, relevance to the main change, uncertainty, a specific understanding target, and exact evidence selected by the provider. Related edits may span files.
2. Preserve evidence provenance. Providers select bounded snippet indexes; local code resolves them to captured references. Reject invalid indexes, unrelated evidence, and findings without actual changed-line support. Never silently attach the first snippet.
3. Improve supporting context. Select test windows around changed identifiers and caller windows around actual call sites. Keep privacy filters, candidate-index reads, size limits, and explicit omissions. Missing necessary evidence prevents a blocking question.
4. Rank findings by consequence and relevance; diversify distinct understanding targets. Remove mandatory intent-first ordering and generic quota fillers. Keep repository policy minimums: insufficient supported findings produce an actionable limitation, never a false completed review.
5. Generate questions from selected findings, preserving their own expected answer and citations. Add a separate semantic critique over the whole question set for unsupported premises, importance, answerability, overlap, and alignment with the selected findings. One bounded repair attempt; no fabricated confidence or generic fallback.
6. Expose an optional repository-scoped stated goal in configuration (and CLI environment), redact it, include it in context/reuse identity, and distinguish it from inferred intent.
7. Add deterministic regression and benchmark scenarios: payment retries, removed authorization, compatibility changes, cosmetic distractions, cross-file behavior, missing context, duplicate questions, and unsupported claims. Exercise both provider adapters. Keep live model quality testing separate from mocked plumbing tests.
8. Build and package the updated tool. Provide a manual evaluation protocol before claiming improved real-model question quality.

## Acceptance criteria

- No question is selected solely because a snippet contains a risk keyword or appears first.
- Selected evidence is both structurally valid and checked for semantic support.
- Every selected target has a concrete consequence or explains the central behavior.
- Uncertainty, duplicate questions, or insufficient useful findings never trigger generic blocking filler.
- Failed critique cannot save a successful question set.
- Changed code remains complete; supporting context limits are explicit.
- Existing commit/push enforcement and privacy boundaries remain enforced.

## Test protocol with the maintainer

Use a disposable repository and the same fixed diffs for each provider. Record selected behaviors, question wording, expected understanding, citations, and critique result. Score main-idea coverage, consequence relevance, support, answerability, and non-repetition (0–2 each). Include reasonable paraphrases, incorrect answers, and valid developer disagreement. Do not accept a change merely because the model gives itself high confidence. Review failures and compare against the prior release before changing default policies.

## Implemented status (0.4.20)

The sequence above is implemented and covered by automated regression tests. Related-source investigation is bounded identifier search in the candidate index; it does not make arbitrary model-requested filesystem reads. Selection failures stop preparation without weakening policy. Replacement and rephrasing are also checked against the full question set. Existing 0.4.19 questions require fresh preparation under question style version 6.

A focused live Codex regression on mixed priorities is recorded in `QUESTION_QUALITY_TESTING.md`. Version 0.4.22 adds explicit evidence labels, scoped answerability, bounded independent corrections, and failure/consent recovery. Repeated human evaluation across fixtures and providers remains necessary; mocked tests do not establish live model quality.
