## Summary

Describe the user-visible outcome and why the change is needed.

## Verification

List the automated and manual checks you ran.

## Risk and privacy

Describe effects on Git identity, hooks, receipts, provider payloads, local
state, compatibility, and recovery. Write "None" when these boundaries are not
affected.

## Checklist

- [ ] The change is focused and includes tests where behavior changed.
- [ ] Documentation and configuration examples are updated where needed.
- [ ] `CHANGELOG.md` includes user-visible changes under `Unreleased`.
- [ ] No credentials, proprietary source, generated packages, or private
      `.git/cruxcue` state are included.
- [ ] `pnpm check` passes locally.
