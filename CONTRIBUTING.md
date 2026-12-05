# Contributing to CruxCue

Thank you for helping improve CruxCue. Contributions of code, tests,
documentation, design feedback, and reproducible bug reports are welcome.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
Security vulnerabilities must be reported privately according to
[SECURITY.md](SECURITY.md), not through a public issue.

## Before opening a change

For a bug, first search the
[issue tracker](https://github.com/teadulellari/CruxCue/issues). If the issue
does not exist, open one with the smallest useful reproduction, your operating
system, Node.js and Git versions, whether you used the CLI or VS Code, and the
expected and actual behavior. Remove secrets and proprietary source from logs.

For a substantial feature or behavior change, open an issue before investing in
an implementation. Describe the user problem, proposed scope, privacy and Git
gate implications, and how the change can be tested. Small fixes and
documentation improvements can go directly to a pull request.

## Development setup

Requirements:

- Node.js 22.20 or newer
- pnpm 11.22.0
- Git
- VS Code 1.100 or newer for extension development
- Java 17 only when exercising the Spring fixture

Install and verify the repository:

```bash
corepack enable
corepack prepare pnpm@11.22.0 --activate
pnpm install --frozen-lockfile
pnpm check
pnpm test:extension-host
pnpm test:clean-install
pnpm test:vsix-install
pnpm package:vsix
pnpm package:smoke
```

If Corepack is unavailable, install the pinned pnpm version through a trusted
method appropriate for your environment. Do not change the lockfile merely to
work around a local package-manager mismatch.

The deterministic test suite does not make live AI-provider requests. A change
to provider transport should include fake-client coverage and document any
manual live validation performed by the contributor.

## Design constraints

Changes must preserve these boundaries:

- Git identity, policy, signatures, receipts, bypasses, and hook decisions are
  deterministic and provider-independent.
- AI output, repository contents, filenames, configuration, and developer input
  are untrusted data.
- Blocking questions cite evidence from the captured immutable Change Set.
- Remote source transmission requires valid repository/provider consent and
  deterministic redaction.
- Existing Git hooks are preserved and run exactly once.
- No telemetry is added without an explicit, separately reviewed product and
  privacy decision.

Read [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) before changing trust
boundaries, storage, hooks, provider transport, or webview behavior.

## Pull requests

Keep changes focused and include:

- a concise explanation of the user-visible outcome;
- tests for new behavior and regression tests for fixes;
- documentation and configuration updates where relevant;
- privacy, compatibility, and recovery notes for changes that affect them;
- an entry under `Unreleased` in [CHANGELOG.md](CHANGELOG.md) for a
  user-visible change.

Run the automated commands from **Development setup** before requesting review.
CI runs the standard checks on macOS, Linux, and Windows and the extension-host
and clean-install gates on Linux.

Do not commit API keys, signing material, generated `dist` output, VSIX files,
coverage, dependency directories, or fixture build output.

## Commit and review expectations

Use clear imperative commit subjects, such as `fix(gate): reject a stale
receipt`. A pull request does not need to contain only one commit, but its final
history should remain understandable.

Reviewers may request changes when a contribution weakens exact-change binding,
fails open, sends additional data remotely, introduces unbounded input, or
claims analyzer certainty that the evidence cannot support.

## Licensing

Except where explicitly stated otherwise, contributions intentionally submitted
for inclusion in CruxCue are licensed under the Apache License 2.0, consistent
with section 5 of that license. You retain copyright in your contribution.
