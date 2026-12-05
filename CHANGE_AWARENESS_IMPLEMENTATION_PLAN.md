# CruxCue Change-Awareness Implementation Plan

Status: Phase 1 implemented; Phases 2–6 partially implemented
Direction approved: 2026-08-26

Current implementation notes:

- Phase 2: the provider-independent Work Context model and redaction exist, but no VS Code or CLI capture editor, context hash binding, or selective regeneration is shipped.
- Phase 3: review concepts are ranked and low-risk checks can skip, but stated-intent mismatch detection and a documented critical-risk tier are not complete.
- Phase 4: paraphrase-aware evaluation, saved attempts, focused feedback, hints, explanations, and restatement are implemented; the final review-ready summary is not.
- Phase 5: the focused prepared-review experience is largely implemented; missing Work Context capture prevents the phase from meeting all exit behavior.
- Phase 6: legacy open-question regeneration and Java/Python coverage exist, but the complete language matrix and live qualitative acceptance are pending.

## Product decision

CruxCue is a change-awareness and code-review preparation tool. It preserves exact Change Set identity, deterministic Git enforcement, evidence grounding, privacy controls, one-use bypasses, signed receipts, and receipt invalidation. It does not require full mastery or turn implementation details into a difficult quiz.

The normal check should help a developer explain:

- what they intended;
- what actually changed;
- the main behavior;
- the most important risk, when material;
- validation evidence and remaining uncertainty.

## Delivery order

### Phase 1 — Awareness model and lower friction (implemented)

- Add provider-independent Work Context schemas for a goal, pasted text, local files, and future external providers.
- Redact Work Context before it enters a remote context package.
- Persist a grounded Change Brief with every newly generated check.
- Show Goal/Inferred goal, What changed, Important areas, Main risk, Validation, and Unresolved before the questions.
- Change default required counts to low 0, medium 1, and high 2.
- Generate questions in review-preparation order: intent, important risk, then validation when a third question is explicitly required.
- Replace analyzer-heavy fallback wording and long thesis text in “Why this matters” with conversational guidance.
- Keep all previous exact receipt and gate checks unchanged.

### Phase 2 — Work Context capture and snapshot binding (core groundwork only)

- Add one compact Work Context editor to the focused VS Code view.
- Support a short goal, pasted requirement text, and a selected local Markdown/text file.
- Save Work Context per selected Change Set and include its canonical hash in question reuse decisions.
- Regenerate the brief and only affected questions when Work Context changes.
- Reuse repository/provider consent unless the resulting payload privacy profile changes.
- Do not add Jira or another tracker integration; external providers use the same core model later.

### Phase 3 — Essence-based brief and question selection (partial)

- Compare stated intent with actual changed behavior and surface meaningful mismatches under Unresolved.
- Rank concepts by reviewer value rather than by file order or analyzer output order.
- Exclude generated logs, build output, and analyzer diagnostics from primary question evidence; retain them only as optional supporting evidence.
- Make question count concept-aware inside the risk limits instead of filling a fixed template.
- Generate a brief without blocking questions for low-risk changes.
- Add an explicit critical-risk tier only after deterministic escalation rules are documented and tested.

### Phase 4 — Supportive answer evaluation (partial)

- Judge evidence-based meaning and accurate paraphrases, not exact wording.
- On a miss, show one short explanation, the best evidence link, and one focused follow-up.
- Keep failed answers and follow-up progress saved without restarting the set.
- Prevent hints from becoming model answers or requiring CruxCue-internal terminology.
- Produce a final review-ready summary from the developer’s accepted answers.

### Phase 5 — Focused daily experience (partial)

- Open directly to the saved Change Brief and current question.
- Keep one persistent primary action: Submit and continue, then Commit verified Change Set.
- Keep payloads, graphs, hashes, manifests, learning history, and analyzer diagnostics under Technical details.
- Make preparation, draft saving, question saving, continuation, and verification automatic.
- Ask for a user decision only for missing Work Context choices, changed privacy risk, invalid questions, or explicit bypasses.

### Phase 6 — Acceptance and migration (partial)

- Migrate or clearly regenerate old fixed-format active checks without weakening existing receipts.
- Test low, medium, high, and eventually critical workflows on Java, Python, TypeScript, and mixed repositories.
- Qualitatively review generated briefs/questions on real changes for usefulness, depth, latency, and bypass pressure.
- Verify that any behavior-affecting Change Set edit invalidates final verification while unaffected saved answers are preserved safely.

## Explicitly deferred

- Jira, GitHub Issues, GitLab Issues, and Linear integrations.
- Team/server verification and remote policy administration.
- Automatic critical-risk classification without documented deterministic rules.
- More question interaction types unless user testing demonstrates a clear supporting use.
