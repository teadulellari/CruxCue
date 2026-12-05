# Public beta release checklist

Status: **release code and local packaging checks pass; public-repository CI,
release artifacts, publisher sign-in, and Marketplace publication must be verified**.

This checklist covers the first public release. The current local suite has
231 tests. Record public workflow results without importing development history.

## Engineering release gate

- [x] Apache-2.0 license, notices, security policy, support policy, contribution
  guide, and code of conduct are present.
- [x] Package/runtime versions are aligned at `0.4.23`.
- [x] Unit and Git integration suite passes locally with global Git configuration disabled: 51 files, 231 tests verified (including preparation caching, batching, deadlines, source-derived answer regressions, Windows durability error handling, and Git stdin handling; verified 2026-12-05).
- [x] Extension-host activation, command registration, workflow opening, and
  Workspace Trust declaration pass in an isolated VS Code host.
- [x] TypeScript, Go, mixed-language, binary, and oversized fixtures pass.
- [x] Packed CLI installs, analyzes TypeScript/Java, initializes keys, and
  installs hooks in a fresh repository.
- [x] Packaged VSIX installs into a clean VS Code profile with the expected ID
  and version.
- [x] Marketplace metadata, repository and issue links, original 256 px icon,
  listing documentation, current product screenshots, and license assets are
  packaged.
- [x] Production VSIX contains no source map and is below the 5 MB release cap
  (0.4.23 packaging smoke verified 2026-12-05).
- [x] Tagged GitHub releases rerun all gates and attach checksummed CLI and VSIX
  artifacts.
- [x] Local Codex live generation/evaluation acceptance passed against the
  synthetic TypeScript fixture on 2026-09-14.
- [x] OpenRouter live generation/evaluation acceptance passed from a maintainer
  environment with a funded key.

## Publication gate

- [ ] Create a public repository with only the current release snapshot.
- [ ] Pass the complete macOS/Linux/Windows CI matrix in the public repository.
- [ ] Verify source, documentation, and versioned screenshots without signing in.
- [ ] Create or confirm ownership of the `teatosun` Marketplace publisher. Upload
  the tested VSIX manually for the first release, or configure GitHub Marketplace
  Trusted Publishing; do not introduce a global Azure DevOps PAT.
- [ ] Create and push an annotated `v0.4.23` tag, wait for the artifact workflow,
  and verify every SHA-256 checksum.
- [ ] Publish the exact tested VSIX to the VS Code Marketplace and install it
  from the public listing in a clean profile.
- [ ] Verify the Marketplace README, screenshots, icon, license, repository,
  issue, support, and privacy links after publication.
- [ ] Announce beta limitations: local enforcement, richer Java/Spring analysis,
  lexical fallback elsewhere, and provider account/credit requirements.

## Optional standalone CLI publication

The extension bundles its hook CLI, so npm publication does not block Marketplace
publication.

- [ ] Confirm `cruxcue` is still available on npm immediately before its
  first publication.
- [ ] Authenticate an npm maintainer with 2FA and publish the first public CLI
  package; verify install from the registry in a new repository.
- [ ] Configure npm Trusted Publishing for the final publish workflow before
  automating later versions; do not store a long-lived npm token.

## Feedback gate before v1.0

- [ ] Keep the Marketplace listing marked **Preview** throughout beta.
- [ ] Collect structured feedback from at least five external users across at
  least three repositories, including Java and one non-Java language.
- [ ] Triage every beta report; resolve all confirmed data-loss, credential,
  incorrect-gate, installation, and unrecoverable-workflow defects.
- [ ] Re-run both live-provider acceptances after the final beta fix.
- [ ] Publish at least one beta patch from the tagged workflow and verify upgrade
  behavior from the previous beta.
- [ ] Document the supported platforms/languages from evidence, then decide
  whether the observed reliability justifies removing `preview` and declaring
  v1.0.

Do not mark this checklist complete based only on mocked tests or maintainer
usage. External feedback and public-install evidence are release requirements.
