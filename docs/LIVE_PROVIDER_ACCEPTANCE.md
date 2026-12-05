# Live provider acceptance

Live acceptance is deliberately separate from the default automated suite. It
sends only the checked-in TypeScript bulk-discount fixture, requires an explicit
`--confirm-send`, and records no prompt, answer, credential, or provider output.

```bash
npm run acceptance:provider -- --provider codex --confirm-send
npm run acceptance:provider -- --provider openrouter --confirm-send
```

The OpenRouter run requires `OPENROUTER_API_KEY`. The Codex run uses the local
Codex installation and its existing sign-in.

## Latest acceptance evidence

| Date | Provider | Fixture | Generation | Evaluation | Result |
| --- | --- | --- | --- | --- | --- |
| 2026-09-14 | Local Codex CLI 0.152.1, default model | `typescript-sample/add-bulk-discount` | 1 grounded question | Structured response; answer passed | Pass |
| 2026-09-14 | OpenRouter, configured model | `typescript-sample/add-bulk-discount` | 1 grounded question | Structured response; answer passed | Pass |

The passing Codex and OpenRouter runs completed on macOS arm64 and verified each
real provider transport, response schema, evidence grounding, and
answer-evaluation path. Mocked OpenRouter error, fallback, and schema tests
remain part of the normal test suite.
