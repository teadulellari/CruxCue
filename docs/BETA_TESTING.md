# Public beta testing

CruxCue 0.x is a public beta. Use it first in a repository where you can
recover local Git metadata and review every generated gate decision.

## Install a release candidate

Download the `.tgz`, `.vsix`, and `SHA256SUMS` files from the same GitHub
release, verify their checksums, then install either surface:

```bash
npm install --global ./cruxcue-X.Y.Z.tgz
code --install-extension ./cruxcue-X.Y.Z.vsix
```

Published registry builds use `npm install --global cruxcue`. The VS
Code Marketplace listing uses the identifier
`teatosun.cruxcue`.

The CLI command is `cruxcue`; repository configuration uses `.cruxcue.yml`
and `.cruxcueignore`. Provider environment variables use the `CRUXCUE_` prefix.

For an earlier development installation, uninstall the older extension and reload
VS Code before using 0.4.19. CruxCue detects the conflicting extension and pauses
its preparation until it is removed. Run **CruxCue: Select Repository**, then
**CruxCue: Initialize Repository**. Setup uses the bundled CLI and requires Node.js
22.20 or newer on PATH; a global CLI installation is not needed.

Initialization replaces recognized old hook wrappers, including duplicate chains,
while preserving unrelated original hooks. Conflicting backups stop migration
without overwriting them. Existing configuration and ignore files are copied to
the current names without overwriting current files. Review and stage the new
configuration; the indexed legacy policy remains effective until then. Old local
receipts/history stay untouched and are not imported. Complete a fresh review.

In a workspace with multiple Git repositories, choose the repository explicitly
or select files in its Source Control Changes section. Cross-repository selections
are rejected. Switching repositories closes the old review; each repository keeps
its own selected changes. A selection that cannot be restored requires reselection.

CruxCue is disabled in untrusted VS Code workspaces. Review the repository
before trusting it. `cruxcue init` installs managed local Git hooks and stores
private state under Git metadata; inspect the command output before proceeding.

## A useful beta session

1. Run `cruxcue doctor` and record only sanitized failures.
2. Review a small source change, then a mixed-language or larger Change Set.
3. Confirm that unrelated staged work remains outside the VS Code Change Set.
4. Complete an Understanding Check with Local Codex or OpenRouter.
5. Change one reviewed line and confirm the previous receipt no longer unlocks
   the commit.
6. Exercise recovery or the explicit audited bypass in a disposable branch.
7. Submit the **Public beta feedback** issue form.

Never attach API keys, provider prompts, proprietary source, raw context
payloads, or private `.git/cruxcue` records to an issue.
