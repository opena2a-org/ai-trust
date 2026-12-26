# Command reference

The `check`, `audit` and `batch` commands, their main options, the trust levels and the exit codes. The [README](../README.md) covers install and the first run.

## Scope: AI packages only

ai-trust verifies trust for AI-native packages. For everything else, use HMA.

| Your package is... | Use |
|---|---|
| MCP server, A2A agent, skill, AI tool, LLM | `ai-trust` |
| General-purpose library (express, chalk, typescript, etc.) | `npx hackmyagent check <pkg>` |
| Full codebase security audit | `npx hackmyagent secure .` |

`ai-trust audit package.json` audits AI packages in the trust table and separately lists libraries in an "Out of scope" section with an HMA pointer.

Running `ai-trust check express` on a general-purpose library returns an "out of scope" verdict with a redirect to `npx hackmyagent check express`. Intentional. ai-trust is for AI packages only.

## Commands

### `check`

Download a single AI package, scan it locally, and print its trust verdict. `--no-scan` prints the registry's verdict instead, without downloading.

```bash
ai-trust check @modelcontextprotocol/server-filesystem
ai-trust check my-custom-agent --type a2a_agent
ai-trust check @modelcontextprotocol/server-postgres --json
ai-trust check mcp-server-xyz --contribute                    # download + scan + share
ai-trust check server-filesystem --no-scan                    # registry lookup only
ai-trust check /path/to/local --scan-path /path/to/local      # scan a local directory
```

Flags: `--type` (one of `mcp_server`, `a2a_agent`, `skill`, `ai_tool`, `llm`, `library`), `--contribute`, `--no-scan`, `--no-deep`, `--scan-path`, `--all`, `--json`, `--no-registry` (see [Running without the registry](#running-without-the-registry)).

Any other `--type` value stops `check` before any lookup, download or scan, with exit code 1 and one line on stderr, `Error: --type must be one of mcp_server, a2a_agent, skill, ai_tool, llm, library; got "<value>"`. With `--json`, the same text is printed on stdout as `{"error": "..."}`. The registry looks a package up by name and type when `--type` is given, so with `--no-scan` a package it has under another type is not found, and the not-found block names the type it was asked for: `Package not found: <name> (npm, type a2a_agent)`.

### MCP server shorthand

```bash
# These are equivalent:
ai-trust check server-filesystem
ai-trust check @modelcontextprotocol/server-filesystem

# Third-party MCP servers use their own package names:
ai-trust check mcp-server-kubernetes
ai-trust check @supabase/mcp-server-supabase
ai-trust check @cloudflare/mcp-server-cloudflare
```

`server-*` resolves to `@modelcontextprotocol/server-*`. Third-party `mcp-server-*` packages are looked up by their actual name.

### Local scan and registry lookup

`check` downloads the package and scans it locally using [HackMyAgent](https://github.com/opena2a-org/hackmyagent), whether or not the registry has it, so the verdict comes from the current scanner rather than an older registry score. Packages the registry classifies as general-purpose libraries are not scanned; they get the out-of-scope notice. There is no prompt, so the same command works in a terminal and in CI:

```bash
ai-trust check mcp-server-xyz --contribute                     # download + scan + share
ai-trust check server-filesystem --no-scan                     # registry lookup only, no download
```

With `--no-scan`, a package the registry does not have exits 2 and points at the plain `check` command to scan it. `--scan-if-missing` is accepted for compatibility and changes nothing, since every in-scope package is scanned.

The registry's answer names the date of the registry's scan in its header (`scanned 228 days ago (stale)`), or says `scan date not recorded` when the answer carries no date, or `not scanned` when it carries no date and its scan status names no scan. When the answer carries a date but its scan status is not a finished one, the Trust line shows no score and says why, with that date (`Trust     score not shown: the registry's scan status is pending · last recorded scan 231 days ago (stale)`), and the `Scan locally` next step is the command that measures the package now. The answer carries counts of critical and high findings, not the findings themselves, so a count above zero says so (`Findings  0 critical · 1 high (details not returned) · scan status warnings`), and the `Fresh scan` next step is the command that measures the package now (`ai-trust check openai`, or `ai-trust check pip:<name>` for a PyPI package).

When the default `check` finds the package in the registry and the registry's trust score and the local scan's security score differ by more than 20 points out of 100, the scan output prints both scores with their dates, and does not say why they differ: `Registry 79/100 (scanned 228 days ago) vs this scan 100/100 (today)`.

Local scans run HMA with NanoMind semantic analysis enabled by default. Pass `--no-deep` for static-only. The first deep scan downloads the scanner's classifier model from huggingface.co into `~/.nanomind/models`: `tokenizer.json`, `nanomind-tme.onnx` and `nanomind-tme.onnx.data`. A download from huggingface.co can be redirected to another Hugging Face host, such as `us.aws.cdn.hf.co`. Later deep scans do not download the model again, and a `--no-deep` scan does not download it. A deep scan also appends the scanner's integrity event log to `~/.nanomind/integrity-events.jsonl`; a `--no-deep` scan writes nothing under `~/.nanomind`.

If the scanner cannot be started, `check` says why on stderr and exits 1, or 2 with `--scan-path`. With `--json`, the reason is the `"error"` of one object on stdout, with `"found": false`, as for a scan that fails; the object also names the package's `"ecosystem"`, except with `--scan-path`.

Text output prints the first 10 findings, by severity, then a line that counts the rest and gives the command that prints them: `+ 15 more findings (show all: ai-trust check dvaa --scan-path ./dvaa --no-deep --all)`. `--all` prints every finding with its fix. `--json` output is not truncated.

With `--scan-path`, a finding with a file and a line also prints the command that shows that line: `Verify: sed -n '13p' kitchen/SKILL.md` for `--scan-path ./kitchen`. The path is the `--scan-path` directory joined with the finding's file, so for a relative directory the command runs from the directory `check` ran in. `--json` gives the same command in the finding's `verify` field. A finding whose file is not in the directory names the file its fix would create: its location reads `package-lock.json (not present)`, the verdict names it as `Dependency Lock File (no package-lock.json)`, and it has no Verify line. A finding the scanner gives no fix for says so and names the command that describes the check: `Fix: none supplied by the scanner for DEP-001; background: npx hackmyagent explain DEP-001`. In `--json` such a finding has no `fix` field. A downloaded package's findings have no Verify line, because the downloaded copy is deleted after the scan.

### `audit`

Parse dependency files and audit AI packages. Reads a file named `package.json` (npm) or a requirements file (PyPI): a `.txt` file whose name contains `requirements` (`requirements.txt`, `requirements-dev.txt`, `dev-requirements.txt`), a bare `requirements`, or a `.txt` file in a directory named `requirements` (`requirements/dev.txt`). Any other file is refused before it is read or anything is looked up, with exit 1: `Error: audit reads package.json or requirements.txt; README.md is neither.` A `package.json` whose top level is not an object, or whose `dependencies` or `devDependencies` is neither an object nor `null`, is refused before anything is looked up, also with exit 1: `Error: package.json is not a dependency file: "dependencies" is a string, not an object of package names. Fix it, then re-run.` Libraries get partitioned into an "Out of scope" section.

When `audit` exits 2, the Summary says why before the other sections, on one line that names every dependency that fails the gate, and gives the command to run next: `Audit failed: 2 dependencies are not in the registry and were not scanned: @anthropic-ai/claude-code, nonexistent-mcp-xyz-999`, then `Next: ai-trust audit package.json --scan-missing`. A dependency found below `--min-trust`, library or not, is named on the same line, after any missing ones (`; 1 below minimum trust level 2: <name>`). With no dependency missing, the next step is `ai-trust check <name>` for the first one below the level (`ai-trust check pip:<name>` for a requirements file), and after a scan of the missing packages (`--scan-missing`, or yes at the prompt on a terminal) it is `ai-trust check <name>` for the first package that is still missing. The line `All 5 AI packages meet minimum trust level 2.` is printed only when `audit` exits 0; the exit code and the Summary are decided by the same check. `batch` prints the same Summary, with `ai-trust check <name>` for the first name the registry does not have. Each missing name is also listed in its section: an AI package in the Summary, an unclassified name in the "Unclassified" section, and a library under "Out of scope (libraries)" as `Not found in registry: <names>`.

```bash
ai-trust audit package.json
ai-trust audit requirements.txt
ai-trust audit package.json --min-trust 3                      # require a scan (default 2)
ai-trust audit package.json --scan-missing --contribute        # scan unknown AI packages
```

`--min-trust` defaults to 2 (Listed), so a package that is listed but not yet scanned meets the threshold and exits 0. Pass `--min-trust 3` to fail the gate on any package without a HackMyAgent scan.

Example output for the sample project in [`docs/demo/package.json`](demo/package.json) (five MCP packages, five libraries):

```
  5 AI packages audited · 5 libraries out of scope

  PACKAGE                                  TYPE          VERDICT   TRUST       SCORE           SCAN      LAST SCAN
  ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  @modelcontextprotocol/sdk                MCP server    PASSED    Scanned     ━━━━━━━━ 71     warnings  -
  @modelcontextprotocol/server-filesystem  MCP server    PASSED    Scanned     ━━━━━━━━ 79     warnings  233 days ago (stale)
  @modelcontextprotocol/server-memory      MCP server    PASSED    Scanned     ━━━━━━━━ 79     warnings  233 days ago (stale)
  @modelcontextprotocol/server-github      MCP server    LISTED    Listed      --              -         -
  mcp-server-kubernetes                    MCP server    LISTED    Listed      --              -         -

  All 5 AI packages meet minimum trust level 2.

  ── Out of scope (libraries) ────────────────────────────────
  ai-trust is for AI packages. For general security, use HackMyAgent.
  chalk, commander, express, typescript, vitest

  Blocked > Warning > Listed > Scanned > Verified

  ── Next Steps ──────────────────────────────────────────────
  Library security:  npx hackmyagent secure .
```

### `batch`

Look up trust verdicts for multiple AI packages at once. Non-AI packages get partitioned into the "Out of scope" footer.

```bash
ai-trust batch @modelcontextprotocol/server-filesystem @modelcontextprotocol/server-postgres
ai-trust batch my-server-a my-server-b --type mcp_server
ai-trust batch react vue express lodash chalk
```

Flags: `--type` (one of `mcp_server`, `a2a_agent`, `skill`, `ai_tool`, `llm`, `library`), `--min-trust` (trust level 0-4, default 2).

Any other `--type` value stops `batch` before it looks anything up, with exit code 1, as for `check`. A package the registry has under a type other than the `--type` value is listed in a `Type mismatch` section under the type it is registered as (`This package is registered as mcp_server, not a2a_agent:`), with the `ai-trust batch <name> --type <registered type>` command that looks it up as that type, and `batch` exits 2. The Summary's `Audit failed` line names it, `1 dependency is excluded by --type a2a_agent: <name>`, and gives that command as the next step when no dependency is missing or below the level. In `--json` its result is the registry's answer, `"found": true` and `packageType` included, with `"excludedByType": true` added.

In `--json`, a name the registry does not have is given as its `name` and `"found": false`, with no package id, trust level, score or verdict.

`batch` only asks the registry: `batch <names...> --no-registry` is a usage error, exit 1.

## Output options

```bash
ai-trust check server-filesystem --json                                # JSON output for scripting
ai-trust audit package.json --json                                     # JSON audit output
ai-trust check server-filesystem --no-color                            # disable colored output
ai-trust check server-filesystem --registry-url http://localhost:8080  # custom registry endpoint
```

`--registry-url` takes an http or https URL. Any other value stops the command before it runs, with exit code 1 and one line on stderr, `Error: --registry-url must be an http(s) URL, got "<value>". Example: --registry-url https://api.oa2a.org`. With `--json`, the same text is printed on stdout as `{"error": "..."}`. A URL with a user name or password in it (`user:password@` after its `//`) stops the command the same way, without printing the value: `Error: --registry-url must not include credentials (user:password@). ai-trust sends no credentials to the registry; pass the URL without them. Example: --registry-url https://api.oa2a.org`.

## Running without the registry

`--no-registry` is a global option: ask the OpenA2A Registry nothing and share nothing with it on this run.

```bash
ai-trust check mcp-server-xyz --no-registry                    # download + scan, no lookup
ai-trust audit package.json --no-registry                      # download + scan every dependency, no batch
```

With it, `check` and `audit` send the registry no request:

- no lookup of the package name (`check`), and no narrative read for a `skill:` or `mcp:` target;
- no batch of the names in the dependency file (`audit`);
- no scan ping, no scan summary and no published scan, whatever the saved contribution choice is. The run is handled as one with `--no-contribute`. `--contribute` passed with it is ignored, and one line on stderr says that `--no-registry` wins.

What is still sent: each package is downloaded from its package index, npm or PyPI, which receives the package name and the version asked for, since the scan needs the files. Usage telemetry is a separate switch that `--no-registry` does not change. Unless it is off (`ai-trust telemetry off`, or `OPENA2A_TELEMETRY=off` for one run), one usage event still goes to `api.oa2a.org` after the command: the tool name and version, the command name, success, duration, platform, Node.js major version and install ID, and no package name, argument or file path.

`check <name> --no-registry` prints `Registry not asked (--no-registry).` on stderr, then downloads and scans the package. The result carries no registry score: the text output has no line that compares the registry's score with the scan's, and `--json` has no `registry` and no `registryError`. A package the registry classifies as a general-purpose library is scanned as well, since the registry is not asked what it is. The exit code is the scan's.

`audit <file> --no-registry` treats every dependency as one the registry has no data for and scans it, as `--scan-missing` scans those, without the question `audit` asks on a terminal and without the limit of 100 dependencies, which is the batch API's. Where the report would say the registry has no data, it says `Registry not asked`: the header ends with it, the Summary reads `Audit failed: 1 dependency was not scanned (Registry not asked): <name>`, a library that could not be scanned is listed after `Not scanned (Registry not asked):`, and each `ai-trust check` command the report prints carries `--no-registry`. With `--json` the object carries `"registryAsked": false`, `meta.found` counts the dependencies scanned and `meta.notFound` the ones that could not be, and a dependency that was not scanned is its `name`, `"found": false` and `ecosystem` alone.

Two commands only ask the registry, so with `--no-registry` each is a usage error, exit 1, before any request: `check <name> --no-scan --no-registry` and `batch <names...> --no-registry`. `check --scan-path` asks the registry nothing with or without the flag.

## Trust levels

| Level | Label | Description |
|---|---|---|
| 0 | Blocked | Package is blocked due to security concerns |
| 1 | Warning | Package has known issues |
| 2 | Listed | Package is listed but not yet scanned |
| 3 | Scanned | Package has been scanned by HackMyAgent |
| 4 | Verified | Package is verified by the publisher |

## Exit codes

| Code | Outcome |
|---|---|
| 0 | Safe: all queried packages are safe and meet the trust threshold |
| 0 | Out of scope: the package is a general-purpose library, not an AI package, and the registry has not flagged it as warning or blocked |
| 0 | Local scan: `check --scan-path` finished scanning the directory and read at least one file, whatever the verdict. On this path a warning or blocked verdict does not yet exit 2 |
| 1 | Operational error: network failure, file not found, server error, or invalid arguments |
| 2 | Warning or blocked: one or more packages have a warning or blocked verdict (except with `check --scan-path`) |
| 2 | Below threshold: one or more packages fall below `--min-trust` (`audit`, `batch`) |
| 2 | Not found: a package is not in the registry and was not scanned locally, or does not exist on npm or PyPI |
| 2 | Type mismatch: `batch --type` excluded a package the registry has under another type |
| 2 | Local scan could not run: `check --scan-path` found no scanner, or the directory does not exist or could not be scanned. In each case `--json` prints one object on stdout with `"found": false` and the message as `"error"` |
| 2 | Nothing to scan: `check --scan-path` read 0 files in the directory and found none it could not read, so there is no score or verdict. `--json` prints `"scored": false` and `"filesExamined": 0`. A directory whose files were found but could not be read keeps its score, findings and exit code 0 |
