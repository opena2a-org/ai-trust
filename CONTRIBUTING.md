# Contributing

Apache 2.0. PRs from outside the org welcome.

```bash
git clone https://github.com/opena2a-org/ai-trust.git
cd ai-trust && npm install && npm run build && npm test
```

`VITEST_MAX_WORKERS` (the pool size of a test run) and, when it is not set, `LICATION_RUN_CORES` (the cores a build machine says a run may use) say how many programs a test may start at once, and `src/scanner/hma-saved-state.test.ts` follows them: that many cells at a time, with neither set the machine's cores or 8, whichever is less.

Security issues: report privately, not in a public issue. [SECURITY.md](SECURITY.md) gives the reporting route and when we reply.
