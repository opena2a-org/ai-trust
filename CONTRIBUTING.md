# Contributing

Apache 2.0. PRs from outside the org welcome.

```bash
git clone https://github.com/opena2a-org/ai-trust.git
cd ai-trust && npm install && npm run build && npm test
```

`src/scanner/hma-saved-state.test.ts` starts the built CLI and the bundled scanner once for each of its cells, and runs as many cells at a time as `VITEST_MAX_WORKERS` says, or `LICATION_RUN_CORES` when that is not set (with neither, one per core up to 8; never fewer than 2, never more than the machine has cores).

The tests run in a pool of at most `VITEST_MAX_WORKERS` workers when that variable is set; otherwise of `LICATION_RUN_CORES` workers when that is a whole number above 0 (an environment variable a build machine may set to say how many cores a run may use); otherwise of as many workers as the machine has cores, up to 8.

A test that only reads what a command prints, or its exit code, loads the built CLI in the test worker with `runCliInProcess` (`test-support/cli-in-process.ts`) instead of starting a child process; a test file that does start a program has a row in `src/child-run-ledger.test.ts` saying what it starts and why.

Security issues: report privately, not in a public issue. [SECURITY.md](SECURITY.md) gives the reporting route and when we reply.
