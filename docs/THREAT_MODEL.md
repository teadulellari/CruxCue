# Threat model

## Protected properties

- A receipt or bypass must not unlock a different repository, policy, base, reviewed candidate tree, final commit index, or outgoing set.
- A model response must not directly control hook decisions, commands, paths, or signatures.
- Source must not leave the machine without current repository/provider consent.
- Existing Git hooks must run exactly once and remain recoverable.

## Trust boundaries

- Git object IDs, the real index, private candidate index, policy parsing, schemas, signatures, and hook exit codes are deterministic trusted logic.
- Repository text, filenames, model output, developer answers, hook input, and configuration text are untrusted input.
- The selected AI provider is used only for free-text generation/evaluation. OpenRouter and its selected downstream model process the redacted payload remotely. Codex receives the same bounded payload through a locally authenticated CLI session. Hooks never contact either provider.
- Local signing discourages casual tampering; it is not a server security boundary against a user who controls their machine.

## Implemented mitigations

- Canonical repository/base/tree binding and policy hashing.
- Change Sets are built from `HEAD` plus only selected repository-relative paths in a private temporary index and private object directory. Unrelated working changes cannot alter the Change Set identity; editing a selected path does.
- Receipt issuance and every check transition re-capture the selected snapshot. **Commit verified Change Set** uses a private commit index, and the final Git hook validates that exact index, so extra files, races, or later selected-file edits fail closed.
- HMAC signatures with restrictive local file permissions.
  POSIX files use mode `0600`; Windows uses the repository directory's inherited
  ACLs because Node's mode bits do not restrict Windows users or groups. File
  contents are flushed before atomic replacement on every platform. Directory
  flushing is best effort where the operating system does not support it.
- Runtime schemas for policy, provider responses, questions, evaluations, receipts, bypasses, summaries, and stored records.
- Successful submitted answers are kept only in private repository-local Git metadata, signed with the repository key, included only in explicit local exports, and removed by the existing local-data deletion flow.
- Evidence-range/hash checks and deterministic pass derivation.
- Prompt-injection instruction isolation and secret redaction.
- Bounded payloads, provider-scoped consent invalidation, provider timeout/retry limits, and cancellation. OpenRouter data collection is denied per request, while account-level privacy and ZDR controls remain in force.
- Codex credentials remain owned by Codex and are never read or copied by CruxCue. Codex runs ephemerally from a newly created empty temporary directory, in a read-only sandbox with no command approvals, user configuration, or repository rules. Only schema-valid final output is accepted, and temporary request files are removed afterward.
- Atomic replacement, locking, checksums, corruption quarantine, and one-use authorization consumption.
- Argument-array Git execution, repository-relative path validation, CSP-protected webview, escaped UI content, and no model-generated commands.
- An explicit VS Code Workspace Trust declaration disables the extension in Restricted Mode before it can analyze repository content, execute Git, install hooks, or launch a provider.
- Exact pre-push protocol parsing and no silent receipt transfer after base/tree changes.

## Residual risks

- A machine owner can disable hooks, replace the binary, or recover signing material; remote branch protection is outside the MVP.
- Universal hunk and lexical symbol analysis is best-effort and reports unknowns rather than claiming whole-program certainty. Java/Spring enrichment is also lexical/syntactic rather than whole-program semantic analysis.
- OpenRouter, downstream-provider, and Codex privacy ultimately depend on their terms and account settings. A local Codex transport still sends the explicitly approved redacted payload to the Codex service.
- Git for Windows runs managed hooks through Git’s POSIX shell; browser-only VS Code is unsupported.
- Local history may contain code-derived concept labels and bypass reasons until explicitly deleted.
