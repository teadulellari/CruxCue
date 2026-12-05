# CruxCue — Change Awareness

CruxCue helps you understand and verify the exact working-tree Change Set you
intend to commit. Analysis and signed gate state stay local. An AI provider is
contacted only for question generation or answer evaluation, after CruxCue
has prepared and secret-scanned the payload.

## Get started

After installing CruxCue from the Marketplace or a release VSIX:

1. Open a trusted Git workspace.
2. Run **CruxCue: Initialize Repository**.
3. Change a file, select it under Source Control **Changes**, and run
   **CruxCue: Create Change Set from Selection**.
4. Choose Local Codex or OpenRouter, review the Change Brief, and answer the
   focused Understanding Check.
5. Use **Commit verified Change Set** to commit exactly the reviewed changes.

The extension includes the CLI used by its Git hooks; a separate npm installation
is not needed. The standalone `npm install --global cruxcue` command becomes
available after the CLI's separate npm publication.

CruxCue requires VS Code 1.100 or newer. The CLI requires Node.js 22.20 or
newer.

Choose a locally installed, signed-in Codex CLI or an OpenRouter API key with
available credits. The extension is free; your provider may charge for AI use.

![CruxCue Change Flight Recorder showing a focused Understanding Check](media/workflow.png)

## What is included

- Deterministic analysis for Java and text-based languages, including
  TypeScript, JavaScript, Python, and Go.
- Focused Understanding Checks prioritized by behavioral importance, grounded in
  changed code, callers, and relevant tests, with an independent quality review.
- Background preparation after saves settle, reuse for unchanged reviews, and
  visible progress with cancellation.
- Local, signed receipts bound to the repository, branch, base commit, and
  reviewed tree.
- Managed pre-commit and pre-push gates with explicit, audited bypasses.
- Local Codex and bring-your-own-key OpenRouter provider options.
- Workspace Trust protection: CruxCue stays disabled until you trust the
  workspace because it reads Git state and installs repository hooks.

## Privacy and support

CruxCue stores analysis, answers, receipts, and signing material inside the
repository's private Git metadata. It does not send telemetry. Remote AI calls
occur only after the payload has been filtered, secret-scanned, and approved
for that repository/provider pair. OpenRouter keys use VS Code SecretStorage;
local Codex credentials remain owned by Codex and are never read by CruxCue.

CruxCue is an open-source public beta licensed under Apache-2.0. Back up
important work and review generated commits before sharing them.

![CruxCue AI provider settings](media/provider-settings.png)

See the project documentation for
[configuration](https://github.com/teadulellari/CruxCue/blob/main/docs/CONFIGURATION.md),
[recovery](https://github.com/teadulellari/CruxCue/blob/main/docs/RECOVERY.md),
[security](https://github.com/teadulellari/CruxCue/blob/main/SECURITY.md), and
[support](https://github.com/teadulellari/CruxCue/blob/main/SUPPORT.md).
