# Proof: ai-trust against `@opena2a/shared` 0.1.4 packed from source

Measured on 2026-12-26 (UTC), before any release of `@opena2a/shared` 0.1.4. Nothing was
published, tagged or released, no dependency range, lockfile, override or acceptance entry was
changed, and no advisory was accepted.

`package.json` asks for `"@opena2a/shared": "^0.1.0"`, so a fresh install of ai-trust takes
0.1.4 the minute it is published. This records what a user of ai-trust then gets.

## Summary

| Question | Answer |
| --- | --- |
| Does ai-trust build with 0.1.4? | Yes, `npm run build` exits 0 |
| Does it lint? | Yes, `npm run lint` exits 0 |
| Do its tests pass? | Yes, 78 files, 2362 tests passed, 4 skipped, exit 0 |
| Does 0.1.4 remove or change an export ai-trust uses? | No |
| Does `npm run audit:consumer` pass for a consumer install that resolves 0.1.4? | **No**, exit 1 |
| Which advisory remains, and through which package? | GHSA-mrhx-c7xc-m3w5 (high), through `ai-trust@0.7.6 > hackmyagent@0.33.2 > @opena2a/shared@0.1.2 > zod@3.25.76` |

Releasing 0.1.4 does not clear the red `audit:consumer` check on its own. ai-trust's own
dependency on the package resolves 0.1.4 and through it zod 4.6.7, but `hackmyagent@0.33.2`,
which ai-trust pins, asks for `@opena2a/shared` at exactly `0.1.2`. A consumer tree therefore
holds two copies of the package, and the second one keeps zod 3.25.76.

## Commits and tools

| What | Value |
| --- | --- |
| ai-trust (`opena2a-org/ai-trust`, `main`) | `de3338c724cb58e7543f0f652204be89f8e1bb1d`, version 0.7.6 |
| opena2a (`opena2a-org/opena2a`, `main`) | `bc10066fa789aec454bf33a43083ee0ad74878a0`, committed 2026-12-26T02:36:04Z, `packages/shared` at version 0.1.4 |
| Node, npm | v26.13.1, 11.20.0, on macOS |
| TypeScript that built the package | 5.9.3, as the package's lockfile resolves `^5.7.0` |
| Registry state of `@opena2a/shared` | versions 0.1.0, 0.1.1, 0.1.2; `latest` is 0.1.2 |
| Registry state of `hackmyagent` | `latest` is 0.33.2, which depends on `"@opena2a/shared": "0.1.2"` |

## 1. The tarball

The package was built the way its `package.json` says (`"build": "tsc"`) and packed:

```
git clone --depth 1 --branch main https://github.com/opena2a-org/opena2a
cd opena2a
npm ci --ignore-scripts --no-audit --no-fund -w @opena2a/shared
npm run build -w @opena2a/shared
cd packages/shared && npm pack --ignore-scripts
```

| Property | Value |
| --- | --- |
| Name | `opena2a-shared-0.1.4.tgz` |
| Package | `@opena2a/shared@0.1.4` |
| Size | 19334 bytes |
| sha256 | `c7204a81bdb1b6bf854da5af7a8dfd69a6068a51667d59b8721a36bb0dfe6491` |
| integrity | `sha512-QnlRo5QLtpUiK/r7Pn4L469S0Pt8I6F6n30PjxpGOBwzfs0XiwwJdEzSSwRc+VVDw80krPiezv5RD7l/0LSPGg==` |
| Dependencies | `js-yaml ^4.1.0`, `zod ^4.6.6` |
| Files | 23 |

File list, with sizes in bytes:

```
11357 package/LICENSE
 3118 package/README.md
 1347 package/dist/config.d.ts
  407 package/dist/config.d.ts.map
 4672 package/dist/config.js
 5554 package/dist/config.js.map
  618 package/dist/history.d.ts
  658 package/dist/history.d.ts.map
 1708 package/dist/history.js
 3403 package/dist/history.js.map
  775 package/dist/index.d.ts
  641 package/dist/index.d.ts.map
 3899 package/dist/index.js
 1399 package/dist/index.js.map
  684 package/dist/types.d.ts
  876 package/dist/types.d.ts.map
  110 package/dist/types.js
  767 package/dist/types.js.map
 3959 package/dist/user-config.d.ts
 1695 package/dist/user-config.d.ts.map
 9739 package/dist/user-config.js
15522 package/dist/user-config.js.map
  841 package/package.json
```

For the comparison in section 5, 0.1.2 was taken from the registry with
`npm pack @opena2a/shared@0.1.2`: 11173 bytes, 26 files, sha256
`de82474051cfe68c6cb8337ebd6d2e7cdf33b9784d9f8b1cbd11c4c315388330`, the integrity this
repository's lockfile records for it.

## 2. Build tree: main, its lockfile, and the tarball

Run by `npm run proof:shared-tarball -- <path>/opena2a-shared-0.1.4.tgz`, which copies the
commit with `git archive` into a scratch directory and runs there:

| Step | Command | Result |
| --- | --- | --- |
| Install the lockfile | `npm ci --no-audit --no-fund` | exit 0 |
| Install the tarball over the registry copy | `npm install --no-save --no-audit --no-fund <tarball>` | exit 0, "added 2 packages, and changed 2 packages" |
| Build | `npm run build` | exit 0 |
| Lint | `npm run lint` | exit 0 |
| Tests, as the repository's check runs them | `npx vitest run --testTimeout=30000 --exclude src/telemetry-exit-cap.test.ts` | exit 0: 78 files passed, 2362 tests passed, 4 skipped |

`--no-save` leaves `package.json` and `package-lock.json` as the commit has them; the copy is
deleted when the run ends, and nothing in this checkout is rewritten.

Copies of the package in that tree after the install:

```
0.1.4  node_modules/@opena2a/shared
0.1.2  node_modules/hackmyagent/node_modules/@opena2a/shared
```

So the tests ran with ai-trust loading 0.1.4. The second copy is `hackmyagent`'s own, moved
under it because 0.1.4 does not satisfy its exact `0.1.2`.

Not run: `src/telemetry-exit-cap.test.ts`, which the check command leaves out and CI's
`npm test` includes.

One further run, by hand and outside the script, installed the tarball with
`npm install --no-save --no-package-lock`, which sets the lockfile aside and re-resolves every
range (46 packages changed, `zod` 4.6.7 and `js-yaml` 4.3.3 among the resolved versions). Build
and lint exited 0 there too, and the same test command passed the same 78 files and 2362 tests.

## 3. Consumer tree: what `npm install ai-trust` resolves once 0.1.4 is out

A consumer has no lockfile of ours: the range is resolved against the registry's version list.
To get that answer before the release, the script runs an overlay registry on 127.0.0.1 for the
length of the run. It serves the registry's own version list for `@opena2a/shared` with 0.1.4
added and tagged `latest`, serves the tarball, and passes every other request on to
`registry.npmjs.org`. npm is pointed at it for the `@opena2a` scope only. An `overrides` entry
or a `file:` dependency was not used, because either forces one version on the whole tree and
would have hidden the second copy found here.

The commit was packed (`npm pack --ignore-scripts`, `ai-trust-0.7.6.tgz`) and installed into an
empty project through the overlay with
`npm install --omit=dev --ignore-scripts --no-audit --no-fund ai-trust-0.7.6.tgz` (exit 0, 138
packages). Copies of the package in that tree:

```
0.1.4  node_modules/@opena2a/shared  (the tarball: the lockfile entry carries its integrity)
    through: ai-trust@0.7.6 > @opena2a/shared@0.1.4
0.1.2  node_modules/hackmyagent/node_modules/@opena2a/shared  (from the registry)
    through: ai-trust@0.7.6 > hackmyagent@0.33.2 > @opena2a/shared@0.1.2
```

`npm audit --omit=dev --json` on that tree reports one advisory:

```
GHSA-mrhx-c7xc-m3w5  high  zod <4.6.6
    through: ai-trust@0.7.6 > hackmyagent@0.33.2 > @opena2a/shared@0.1.2 > zod@3.25.76
```

No other advisory, at any severity, is in the tree. The copy of zod that ai-trust's own
dependency resolves is 4.6.7, outside the advisory's range.

The repository's gate, run through the same overlay:

| Run | Command | Result |
| --- | --- | --- |
| CANDIDATE, the packed commit | `npm run audit:consumer -- --target ai-trust-0.7.6.tgz` | **exit 1**: "Unlisted high advisory in the consumer tree: GHSA-mrhx-c7xc-m3w5 (via zod)"; 138 packages; 0 deprecated packages; no nested copy of `hackmyagent` or `ai-trust` |
| PUBLISHED, `ai-trust@0.7.6` from the registry | `npm run audit:consumer` | exit 1, 133 packages, with 0 critical, 0 high, 0 moderate, 0 low: it fails on the nested `hackmyagent` 0.17.11 and `ai-trust` 0.2.25 and the deprecated `hackmyagent` 0.23.11 that the 0.7.6 release pins, none of which a version of `@opena2a/shared` changes |

For comparison, the CANDIDATE run on the same packed commit without the overlay, which is the
state of `main` today: exit 1 on the same advisory, 136 packages, one copy of the package
(0.1.2). With 0.1.4 the tree grows from 136 to 138 packages and the gate's verdict is unchanged.

Two notes on the numbers. The script was run twice on this commit and tarball, and every result
above was the same in both runs but one count. npm's severity line counts affected packages, not
advisories: the gate printed "4 high" in each CANDIDATE run, with and without the overlay, and
for the script's own install npm printed "3 high" in the first run and "4 high" in the second,
with the one advisory and its path the same in both. Why the first count was 3 was not
established. And the overlay served the version list to every install (7 requests) and the
tarball's bytes to none, because npm already held a file of that integrity in its cache from
the build-tree install; the lockfile entry's integrity is what shows the copy is the tarball.

## 4. Where ai-trust uses the package

Every mention of `@opena2a/shared` outside `node_modules`, the lockfile and the changelog:

| Place | Use | Does 0.1.4 change what it gets? |
| --- | --- | --- |
| `package.json` | `"@opena2a/shared": "^0.1.0"` under `dependencies` | The range admits 0.1.4; that is the subject of this proof |
| `src/telemetry/opt-in.ts`, `resolveBackend()` | `require("@opena2a/shared")`, only when `OPENA2A_HOME` is unset or empty. Checks that `isContributeEnabled`, `setContributeEnabled`, `incrementScanCount`, `shouldPromptContribute` and `dismissContributePrompt` are functions, and uses those five and `getScanCount` | No. All six are exported with the same declarations, and the compiled source of each is identical in 0.1.2 and 0.1.4 |
| `src/telemetry/opt-in.test.ts` | Loads the package with `createRequire` and calls `incrementScanCount()` and `shouldPromptContribute()` against a temporary `HOME` | No. Same declarations and source; the tests pass with 0.1.4 |
| `src/utils/registry-client.test.ts` | Asserts the names of this repository's dependencies, `@opena2a/shared` among them | No. The name is unchanged |
| `src/consumer-deprecations.test.ts` | The string `node_modules/@opena2a/shared` with `version: "0.1.2"` in a hand-written lockfile fixture | No. The package is not loaded |
| `src/contribution-decision-table.test.ts`, comments in `src/telemetry/opt-in.ts` | Prose about the config file the package saves | No. The package is not loaded |

One behaviour change sits under the six functions and does not reach ai-trust. They build the
config path through `getUserConfigDir()`, which in 0.1.4 returns `OPENA2A_HOME` when that is
set to a non-blank value and `~/.opena2a` otherwise; 0.1.2 always returned `~/.opena2a`.
ai-trust loads the package only when `OPENA2A_HOME` is unset or empty, and uses its own local
backend for any other value, so the path it gets from the package is `~/.opena2a/config.json`
with either version.

## 5. Public exports, 0.1.2 from the registry against the tarball

Compared: `dist/index.d.ts` and the four declaration files it re-exports, the compiled
JavaScript, the keys of `require("@opena2a/shared")`, and the file lists.

| Export | Difference | Used by ai-trust |
| --- | --- | --- |
| `getProjectStoreKey(projectPath: string): string` | Added | No |
| `getProjectStoreDir(projectPath: string): string` | Added | No |
| `getUserConfigDir()` | Behaviour changed: returns the resolved `OPENA2A_HOME` when it is set to a non-blank value. Declaration unchanged. `getUserConfigPath()` and everything that reads or writes the user config follow it | Not called directly; see section 4 |
| `loadProjectConfig(startDir?)` | Behaviour changed: `.opena2a.yaml` and `.opena2a.yml` are parsed as YAML (`js-yaml`, core schema) where 0.1.2 passed them to `JSON.parse`; `opena2a.config.json` is a fourth file name tried after the three of 0.1.2. Declaration unchanged | No |
| `projectConfigSchema` | Type changed: a zod 4 `ZodObject` (`z.core.$strip`, object-form `ZodEnum`) where 0.1.2 declared a zod 3 `ZodObject`. The source that builds the schema (fields and defaults) is unchanged, and `ProjectConfig` is still `z.infer` of it; validation now runs on zod 4, and its results were not compared here | No |
| Runtime exports | 20 in 0.1.2, 22 in the tarball: the two added above. None removed, none changed `typeof`, no function changed its number of parameters | |
| All other exports: `loadUserConfig`, `saveUserConfig`, `getUserConfigPath`, `isContributeEnabled`, `setContributeEnabled`, `isLlmEnabled`, `setLlmEnabled`, `getRememberedChoice`, `setRememberedChoice`, `incrementScanCount`, `getScanCount`, `shouldPromptContribute`, `dismissContributePrompt`, `loadScanHistory`, `appendScanEntry`, `getLastScan`, `getRecentScans`, and the types `ProjectConfig`, `UserConfig`, `LlmConfig`, `PreferencesConfig`, `TelemetryConfig`, `ScanHistory`, `ScanEntry`, `AdapterType`, `AdapterResult`, `AdapterOptions`, `Finding` | Declarations identical. Compiled source identical; `history.js` and `types.js` are byte-identical | Six of them, see section 4 |

Outside the exports:

- Dependencies: `zod ^3.24.0` became `zod ^4.6.6`, and `js-yaml ^4.1.0` is new.
- Files: `LICENSE` is added. `dist/user-config.test.js`, `.d.ts` and their two maps, the
  package's own compiled test that 0.1.2 shipped, are gone. The package has no `exports` map, so
  that file was reachable by path in 0.1.2; ai-trust imports only the package root.
- A doc comment on `shouldPromptContribute` reads "sharing scan summaries" where it read
  "sharing anonymized scan reports".

No export that ai-trust uses is removed or changed, so the comparison yields no finding.

## 6. What must change, and where

Not in this pull request, which changes no dependency.

1. `opena2a-org/hackmyagent`: release a version whose dependency on `@opena2a/shared` admits
   0.1.4. Its latest release, 0.33.2, asks for exactly `0.1.2`, and that copy is the one path
   by which the advisory stays in a consumer tree of ai-trust.
2. This repository, after that release: raise the exact `hackmyagent` pin in `package.json` to
   it, in a pull request of its own, and run this proof again. The `audit:consumer` check on
   `main` clears when both have happened, not when `@opena2a/shared` 0.1.4 is published.

`@opena2a/shared` 0.1.4 itself needs no change for ai-trust: the build, the lint and the tests
pass with it and it changes nothing ai-trust uses.

## Repeating it

```
npm run proof:shared-tarball -- <path-to-tarball>
```

for a tarball of any package under this repository's `dependencies`. It runs sections 2 and 3,
prints the copies and advisories as above, and ends in the result line; it exits 0 when the
tarball is safe to resolve, 1 when it is not or could not be measured, and 2 when the command
line names no tarball to prove. The PUBLISHED run is printed and does not decide the result,
for the reason given in section 3. Its argument handling is tested in
`src/proof-shared-tarball-args.test.ts`. Sections 1, 4 and 5 were done by hand.

The script's result line for this run:

```
RESULT: ai-trust is NOT safe to resolve @opena2a/shared 0.1.4: GHSA-mrhx-c7xc-m3w5 (high) remains in the consumer tree through ai-trust@0.7.6 > hackmyagent@0.33.2 > @opena2a/shared@0.1.2 > zod@3.25.76; audit:consumer, candidate (the packed commit) exited 1
```

RESULT: ai-trust is NOT safe to resolve @opena2a/shared 0.1.4: the consumer audit still fails, because hackmyagent@0.33.2 pins @opena2a/shared at exactly 0.1.2 and that second copy keeps zod 3.25.76 and GHSA-mrhx-c7xc-m3w5 in the tree
