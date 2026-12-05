# Changelog

## 0.4.23

- Fix saved-review writes on Windows and preserve Git's underlying error when it closes input early.
- Fix Marketplace screenshot URLs, include support/security documents, and clarify the bundled CLI and provider requirements.
- Draft selected questions together in one provider request, preserving exact target mapping, evidence checks, and the independent whole-change critique.
- Cache completed analysis and locally validated drafts in bounded worktree-local storage. Identical approved snapshots need no AI requests; changed snapshots always rerun analysis and critique before acceptance.
- Reuse unchanged evidence-backed question drafts across changes without transferring their approval to a different snapshot.
- Resume cancelled or failed runs from completed checkpoints. Stop preparation after a configurable overall limit (90 seconds by default).
- Prepare after saved edits settle (five seconds by default), cancel superseded work, and avoid duplicate pre-generation analysis.
- Show the current stage and elapsed time, and record stage timings in the CruxCue preparation output channel.
- Require the critic to derive an answer from current source before judging the expected-answer rubric; reject desired safeguards presented as current behavior.
