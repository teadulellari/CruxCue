# CruxCue CLI

CruxCue is a local-first change-awareness tool for reviewing and gating Git
changes. The command-line package includes the analyzer, local receipt store,
Git-hook integration, and optional Codex/OpenRouter provider adapters.

## Install

```bash
npm install --global cruxcue
cruxcue --version
```

CruxCue requires Node.js 22.20 or newer. Start in a Git repository with:

```bash
cruxcue init
cruxcue analyze
```

See the [project documentation](https://github.com/teadulellari/CruxCue#readme)
for provider setup, privacy behavior, recovery, and gate semantics.

Licensed under Apache-2.0.
