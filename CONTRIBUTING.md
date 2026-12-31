# Contributing

Apache 2.0. PRs from outside the org welcome.

```bash
git clone https://github.com/opena2a-org/ai-trust.git
cd ai-trust && npm install && npm run build && npm test
```

`src/scanner/hma-saved-state.test.ts` starts the built CLI and the bundled scanner once for each of its cells, and runs as many cells at a time as `VITEST_MAX_WORKERS` says, or `LICATION_RUN_CORES` when that is not set (with neither, one per core up to 8; never fewer than 2, never more than the machine has cores).

Security issues: report privately, not in a public issue. [SECURITY.md](SECURITY.md) gives the reporting route and when we reply.
