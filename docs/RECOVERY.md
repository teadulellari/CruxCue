# Recovery guide

Run `cruxcue doctor` first. It checks repository discovery, policy, both hooks, signing material, analyzer/parser state, local records, receipt state, and CLI provider configuration.

## Provider failure or quota exhaustion

No new receipt is issued. Retry after provider recovery or create an explicitly acknowledged one-use bypass if circumstances permit it. Old receipts never unlock a new change.

## Receipt invalidated

Run `cruxcue status`, reopen the Change Flight Recorder, and complete a check for the current unstaged Change Set. In the VS Code workflow, a change to any reviewed unstaged file invalidates the receipt. Files under Staged Changes remain ignored until unstaged. The index-oriented CLI and normal Git hooks continue to evaluate the index being committed.

## Corrupt state or missing signing key

Corrupt JSON is quarantined with a timestamped suffix. Recreate the interrupted check. If the key is missing, run `cruxcue init`; receipts signed by the missing key must be reissued.

`doctor` distinguishes confirmed corruption from lock contention and filesystem
permission failures. A permission or read-only-filesystem error does not mean a
record was corrupt or quarantined; make the repository's Git metadata writable
by the current user and rerun `cruxcue doctor`.

## Hook conflict or interrupted install

Run `cruxcue install-hooks`. Installation is idempotent and repairs the state where only the preserved backup remains. `cruxcue uninstall-hooks` restores preserved hooks. Unmanaged conflicts are never overwritten silently.

## Rewritten-history push block

Run `cruxcue prepare-reverify <oid>`, open the isolated worktree, complete the check, and retry the original push. Clean up with `cruxcue cleanup-reverify <path> --confirm-remove`.

## Delete all local data

Export first if desired, then run `cruxcue delete-data --confirm-delete`. Hooks remain installed and fail closed. Run `cruxcue init` before committing again.
