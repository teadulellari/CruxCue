# CruxCue

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**Understand AI-assisted code changes before you commit.**

CruxCue is a VS Code extension and CLI that turns selected Git changes into a
short review brief and focused questions. Explain the change in your own words,
then commit the exact snapshot you reviewed.

- **Review only what matters:** select files or individual diff hunks without manual staging.
- **Keep review tied to code:** signed receipts become invalid when reviewed changes change.
- **Keep unrelated work intact:** commit selected changes while other edits stay in your working tree.

![CruxCue showing a focused review question](packages/vscode-extension/media/workflow.png)

Built with TypeScript, Node.js, and the VS Code Extension API. Supports text-based
projects, with deeper Java/Spring analysis. AI checks use Local Codex or OpenRouter.

[Implemented features](docs/FEATURES.md) · [Configuration](docs/CONFIGURATION.md) ·
[Release guide](docs/RELEASING.md) · [Threat model](docs/THREAT_MODEL.md)

## Install and complete your first review

CruxCue is currently a public release candidate and has not yet been published
to the VS Code Marketplace or npm. To try the extension from source:

```bash
corepack enable
corepack prepare pnpm@11.22.0 --activate
pnpm install --frozen-lockfile
pnpm package:vsix
code --install-extension ./packages/vscode-extension/cruxcue-0.4.23.vsix
```

Then open a trusted Git workspace and:

1. Run **CruxCue: Initialize Repository**.
2. Change a file and select it under Source Control **Changes**.
3. Run **CruxCue: Create Change Set from Selection** and choose the exact hunks
   you intend to commit.
4. Configure Local Codex or OpenRouter, review the Change Brief, and answer the
   focused Understanding Check.
5. Select **Commit verified Change Set**. Unselected changes remain in your
   working tree.

The standalone package provides the `cruxcue` command. After the first npm
publication, install it with
`npm install --global cruxcue`.

## Current scope and limits

- Medium- and high-risk checks require OpenRouter or a locally installed and signed-in Codex CLI. A provider-independent no-cost local model path is not shipped yet.
- Unsupported languages receive bounded hunk-level and lexical evidence. Java/Spring is currently the only richer parser-backed analysis path; the planned adapter registry is not implemented.
- An optional review goal can be provided through VS Code's `cruxcue.reviewGoal` setting. Pasted requirements and local context files are not yet captured by the normal workflows.
- Git enforcement is local. A machine owner can disable hooks or replace local software; server-side and organization-wide enforcement are outside the current release.
- The VS Code extension is disabled in Restricted Mode. Trust the workspace before CruxCue can read repository content, execute Git, install hooks, or launch an AI provider.

## How the review works

For normal VS Code use, select one or more files in Source Control **Changes**, open the context menu, and choose **CruxCue: Create Change Set from Selection**. A multi-select lists every changed region; deselect any hunk that does not belong. No manual staging is required.

CruxCue then analyzes the exact Change Set, scans and prepares the allowed AI context, and saves the complete question set in the background. The status bar changes to **CruxCue: N questions ready**. Open CruxCue and answer Question 1 directly. Drafts save automatically, a passing answer opens the next required question, and the final pass issues the receipt automatically. The only final action is **Commit verified Change Set**, which commits exactly the selected hunks while unrelated files and unselected hunks remain in the working tree.

The CLI remains an index-oriented interface for hooks, automation, and advanced use. Stage the intended change before running its analysis commands:

```bash
cruxcue analyze
cruxcue prepare-check --json
```

CruxCue supports OpenRouter and the locally installed Codex CLI. OpenRouter remains the default. To use it, create an OpenRouter API key and add credits. The default model is `openai/gpt-5.6-terra`, selected for reliable structured output and low latency. You can replace it with any compatible OpenRouter model.

```bash
export OPENROUTER_API_KEY="your-openrouter-key"
# Optional: choose another compatible OpenRouter model ID
export CRUXCUE_OPENROUTER_MODEL="openai/gpt-5.6-terra"
cruxcue generate-question --confirm-send
cruxcue answer --answer "your explanation" --confirm-send
```

To use an existing Codex sign-in instead, install Codex, run `codex login`, and select Codex with `CRUXCUE_AI_PROVIDER`. CruxCue never reads or copies Codex credentials. It invokes `codex exec` ephemerally from an empty temporary directory, with a read-only sandbox, no command approvals, ignored user configuration/rules, and a strict JSON output schema.

```bash
export CRUXCUE_AI_PROVIDER="codex"
# Optional: defaults to Codex's current default model and executable
export CRUXCUE_CODEX_MODEL="default"
export CRUXCUE_CODEX_PATH="codex"
cruxcue prepare-check --json
cruxcue generate-question --confirm-send
```

`CRUXCUE_AI_MODEL` overrides the provider-specific model variable. An OpenAI API key is not the same as a ChatGPT/Codex subscription; direct OpenAI API support, when added, must use separately billed API credentials.

Previously saved selection or ordering checks are regenerated as open-ended questions. Required progress always comes from the developer explaining the behavior in their own words.

If a question is unfamiliar, use **Show answer** beside the question tools. CruxCue makes one request to the selected AI provider, saves the evidence-based explanation with the exact Change Set, and restores it when the page reopens. Reading it does not pass the check; submit a short restatement in your own words.

Saved checks carry a question-style version. When the lightweight writing contract changes, unfinished older questions are regenerated automatically instead of remaining in the daily workflow.

For normal use, open the gear in the CruxCue panel or run `CruxCue: Configure AI Provider`. Choose Local Codex or OpenRouter on the dedicated settings page; model, fallback, executable, and timeout controls are grouped under **Advanced settings**. OpenRouter keys are stored in VS Code SecretStorage; Codex uses its existing local sign-in. OpenRouter uses Terra, Luna, and the free router as its default same-provider fallback route. It never falls back to local Codex automatically. The first remote request for a repository/provider asks for one explicit privacy decision. Normal later Change Sets and extension upgrades do not repeat that approval unless the provider or repository privacy policy changes. OpenRouter requests deny provider data collection and require structured-output support; account-level privacy settings, model/provider availability, and terms still apply.

![CruxCue AI provider settings](packages/vscode-extension/media/provider-settings.png)

## Test it in a Python project

Build CruxCue, then run the compiled CLI from your Python repository:

```bash
cd /absolute/path/to/CruxCue
pnpm build

cd /absolute/path/to/your-python-project
node /absolute/path/to/CruxCue/packages/cli/dist/index.js init

# For the CLI, edit a .py file, then stage it. Tests such as tests/test_*.py are discovered automatically.
git add path/to/changed_file.py
node /absolute/path/to/CruxCue/packages/cli/dist/index.js analyze
node /absolute/path/to/CruxCue/packages/cli/dist/index.js prepare-check --json
```

`analyze` should show a `Source:` entry with `[python]`, the containing function or class when it can be identified lexically, convention-matched pytest tests, medium risk for behavioral changes, and an explicit note that deeper runtime relationships remain unknown. Alternatively, leave the file unstaged and use the VS Code Change Flight Recorder to complete the Changes-first workflow.

The repository also includes `fixtures/python-sample` and `scenarios/add-bulk-discount.patch` for a repeatable local smoke test.

## Low-risk commits

Documentation-only and other policy-configured zero-question changes do not receive a fake pass receipt. The commit hook records a signed `PolicySkipEvent` and allows the commit. Use `cruxcue history` to audit these events.

## Commit and push gates

The hooks call only local deterministic commands. They never invoke a model. **Commit verified Change Set** exposes a private exact index to the hook, which must match the reviewed receipt. The real index and unrelated working changes are not included.

```bash
cruxcue verify-staged
git commit -m "verified change"
git push
```

Receipts are archived when issued. The pre-push gate resolves Git’s exact ref-update protocol and matches every outgoing commit to the receipt’s first-parent/base and tree pair. Rebased or otherwise changed history does not inherit a receipt silently.

When the final required question passes, CruxCue also archives a signed copy of every successful question, submitted answer, evaluation, and hint/reveal usage. The archive is keyed by the immutable Change ID and question-set ID; the branch name is retained only for organization. View it at any time with `cruxcue history` or **CruxCue: Show Verification History** in VS Code. Starting another check or switching branches does not replace completed evidence.

For a blocked historical commit:

```bash
cruxcue prepare-reverify <commit-oid>
```

Open the returned isolated worktree, complete CruxCue there, then retry the original push. The archived receipt unlocks the exact commit without another rewrite. Remove the temporary worktree with the printed `cleanup-reverify` command.

If repository policy enables high-risk branch synthesis, the first exact push saves its outgoing set and asks for:

```bash
cruxcue summarize-push \
  --intent "..." --runtime "..." --failure "..." \
  --rollback "..." --validation "..."
```

## Explicit bypasses

A bypass is one-use, short-lived, exact, signed, and never presented as a pass:

```bash
cruxcue bypass \
  --reason "Provider outage during an urgent production repair" \
  --acknowledge-unverified

cruxcue bypass-push \
  --reason "The exact blocked outgoing set must proceed during the outage" \
  --acknowledge-unverified
```

The push bypass can only be created after an exact push has been blocked and is consumed only by the same outgoing set.

## Privacy and local data

CruxCue respects `.gitignore`, `.cruxcueignore`, configured privacy patterns, and environment-file defaults. Common credentials are deterministically redacted before remote calls.

```bash
cruxcue export-data --output ./cruxcue-export.json
cruxcue delete-data --confirm-delete
```

Exports omit signing material. Successful answers are repository-local private data, are included in explicit exports, and are never committed to the repository. Deletion removes checks, answers, receipts, history, consent, bypasses, learning events, and signing material; installed hooks remain fail-closed until `cruxcue init` is run again. Local data otherwise remains until explicitly deleted.

See [configuration](docs/CONFIGURATION.md), [recovery](docs/RECOVERY.md), [threat model](docs/THREAT_MODEL.md), and the [acceptance matrix](docs/ACCEPTANCE_MATRIX.md).

## Develop from source

Requirements:

- Node.js 22.20 or newer
- pnpm 11.22.0
- Git
- VS Code 1.100 or newer for extension development
- Java 17 only for the included Spring fixture

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm package:smoke
pnpm package:vsix
```

If the system Corepack launcher is broken, use `npx --yes pnpm@11.22.0` in
place of `pnpm`. CI runs the full check and packaging smoke on macOS, Linux,
and Windows. See [CONTRIBUTING.md](CONTRIBUTING.md) for the complete contributor
workflow.

## Community and project policies

CruxCue is free and open-source software licensed under the
[Apache License 2.0](LICENSE). Bundled dependency attributions are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Contributions are welcome;
start with the [contribution guide](CONTRIBUTING.md) and follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

The software is free to use and modify, but its currently supported AI providers
may require a paid account, credits, or an eligible subscription.

Use [GitHub Issues](https://github.com/teadulellari/CruxCue/issues) for public
bug reports and focused feature proposals. Read [SUPPORT.md](SUPPORT.md) for
support boundaries. Report vulnerabilities privately according to
[SECURITY.md](SECURITY.md). Release changes are recorded in
[CHANGELOG.md](CHANGELOG.md).
