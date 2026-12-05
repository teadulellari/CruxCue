# Security policy

CruxCue handles source-code context, installs Git hooks, stores local signing
material, and can send explicitly approved redacted context to an AI provider.
Please report security and privacy problems responsibly.

## Supported versions

Until CruxCue reaches 1.0, security fixes are provided for the latest released
version only. Users should reproduce a report against the latest release or the
current `main` branch when practical.

| Version | Supported |
|---|---|
| Latest release | Yes |
| Older releases | No |

## Report a vulnerability privately

Use GitHub's
[private vulnerability reporting](https://github.com/teadulellari/CruxCue/security/advisories/new).
Do not open a public issue for a suspected vulnerability.

Include only the information needed to reproduce and assess the problem:

- affected CruxCue version and interface (CLI or VS Code);
- operating system, Node.js version, Git version, and relevant hook setup;
- impact and prerequisites;
- a minimal reproduction or proof of concept;
- whether source, credentials, signing material, or remote payloads may have
  been exposed;
- suggested remediation, if known.

Do not include real credentials, proprietary repositories, or third-party
personal data. Use a disposable repository and synthetic secrets whenever
possible.

## Response process

Maintainers will aim to acknowledge a complete report within seven days,
confirm severity and next steps after reproduction, and coordinate disclosure
with the reporter. Timelines vary with impact and maintainer availability; this
community project does not provide a guaranteed service-level agreement.

Please allow a reasonable remediation period before public disclosure. A fixed
release will credit the reporter unless they request anonymity.

## Security scope

Examples that are in scope include:

- a receipt or bypass unlocking a different repository, policy, tree, commit,
  or outgoing push;
- hook installation overwriting or executing an existing hook incorrectly;
- source leaving the machine without valid consent;
- secret-redaction bypasses with a realistic credential format;
- command, path, webview, prompt, or configuration injection;
- unsafe permissions on signing material or private local records;
- tampering that is accepted as valid by the local verification logic.

The following are known design limits rather than vulnerabilities by
themselves:

- a machine owner can disable hooks, replace the executable, or read local
  signing material;
- lexical and hunk-level analysis is not whole-program semantic verification;
- third-party provider retention and account security remain governed by that
  provider;
- remote branch protection and organization-wide policy enforcement are outside
  the local open-source tool.

See [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) for the detailed trust model.
