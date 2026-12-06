# Releasing CruxCue

The public repository starts with CruxCue 0.4.23. Each release is built from an
annotated Git tag and contains a VSIX, an optional standalone CLI tarball, and
SHA-256 checksums. The extension remains marked Preview during beta.

## Validate the release

From a clean checkout with Node.js 22.20 or newer:

```bash
corepack enable
corepack prepare pnpm@11.22.0 --activate
pnpm install --frozen-lockfile
node scripts/verify-release-version.mjs v0.4.23
pnpm check
pnpm test:extension-host
pnpm test:clean-install
pnpm package:cli
pnpm package:vsix
pnpm package:smoke
pnpm test:vsix-install
```

Linux extension-host tests need a display; CI uses `xvfb-run -a`. The CI matrix
covers macOS, Linux, and Windows. Six POSIX-shell hook tests run on macOS/Linux
and are excluded on Windows. See the workflow results under
[GitHub Actions](https://github.com/teadulellari/CruxCue/actions).

## Build downloadable artifacts

1. Align the root, core, CLI, extension, and runtime product versions.
2. Update both changelogs and pass the CI matrix.
3. Create and push the annotated release tag, such as `v0.4.23`.
4. Wait for **Release artifacts** to succeed. Download the files from the
   [release page](https://github.com/teadulellari/CruxCue/releases) and verify them
   against `SHA256SUMS`.

The workflow reruns type checks, tests, extension-host checks, clean installs,
and package validation. It creates a GitHub prerelease; it does not publish to
the Marketplace or npm.

## Publish the extension

1. Confirm that the repository, documentation, and tagged screenshot URLs open
   without signing in. The package points to
   `https://github.com/teadulellari/CruxCue` and screenshot paths under
   `v0.4.23/packages/vscode-extension/media`.
2. Sign in to [Marketplace publisher management](https://marketplace.visualstudio.com/manage)
   and confirm access to publisher `teatosun`.
3. Upload the exact checksummed release VSIX. Keep the listing marked Preview.
4. Wait for validation, then install `teatosun.cruxcue` from its public listing
   into a clean VS Code profile. Check the README, screenshots, support links,
   and a small end-to-end review before marking publication complete.
5. Update the README installation instructions and public beta checklist only
   after the listing and clean-profile installation work.

For later automated releases, configure Marketplace Trusted Publishing for the
exact repository, workflow, and environment, then use a compatible `vsce` with
`publish --oidc` and `id-token: write`. Do not add a global Azure DevOps PAT.

## Optional standalone CLI publication

The extension already bundles its hook CLI, so npm publication is independent.
Recheck the `cruxcue` package name, authenticate an npm maintainer with 2FA, and
publish the verified tarball. A first local interactive upload must disable
provenance with `--provenance=false`; do not claim CI provenance for a local
upload. Configure npm Trusted Publishing before automating subsequent releases.

Current platform references:
[VS Code publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension),
[npm provenance](https://docs.npmjs.com/generating-provenance-statements/), and
[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).
