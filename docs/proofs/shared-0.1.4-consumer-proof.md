# Proof: what ai-trust gets when `@opena2a/shared` 0.1.4 is published

Measured on 2026-12-31, before any release. Nothing was published, tagged or released, and no
dependency range, lockfile, override or accepted-advisory entry was changed.

## What changed since this proof was asked for

The proof was asked for when `main` depended on `@opena2a/shared` (`"^0.1.0"`). `main` no longer
does: commit `76b288d` (#330) removed the dependency and moved the three values ai-trust read
through it into ai-trust's own code. So there are two trees a user can get, and the answer differs
between them:

| Tree | Asks for `@opena2a/shared` | What 0.1.4 changes in it |
| --- | --- | --- |
| This repository at `main` (the next release) | no, directly or through any dependency | nothing: the package is not installed |
| `ai-trust@0.7.6`, the version on the registry today | yes, `^0.1.0`, four times (see below) | `@opena2a/shared` 0.1.2 → 0.1.4 and `zod` 3.25.76 → 4.6.7; nothing else |

Both were measured. The second is the one a release of 0.1.4 reaches, for as long as 0.7.6 is the
published version.

## Commits and tools

| | |
| --- | --- |
| `opena2a-org/opena2a` | `e5743bdf55f9168852f1d3db75ccbea5bbc4252a` (`main`, committed 2026-12-31T15:00:37Z), `packages/shared` at version 0.1.4 |
| `opena2a-org/ai-trust` | `76b288da1b34f9ac636d4d72209b10717de759bc` (`main`), with the script, its test and the `proof:shared-tarball` entry of `package.json` that this change adds |
| ai-trust before #330 | `de3338c724cb58e7543f0f652204be89f8e1bb1d`, the last commit whose source loads the package |
| Registry | `registry.npmjs.org`: `@opena2a/shared` holds 0.1.0, 0.1.1 and 0.1.2 (`latest` 0.1.2); `ai-trust` `latest` is 0.7.6 |
| Machine | macOS (darwin), Node.js v26.13.1, npm 11.20.0 |

## 1. The tarball

```bash
git clone --depth 1 https://github.com/opena2a-org/opena2a   # main, read only
cd opena2a
npm ci --ignore-scripts --no-audit --no-fund                 # the monorepo's lockfile; TypeScript 5.9.3
cd packages/shared
npm run build                                                # "build": "tsc", as its package.json says
npm pack --pack-destination <dir>
```

| | |
| --- | --- |
| File | `opena2a-shared-0.1.4.tgz` |
| Size | 30,126 bytes packed (npm reports 30.1 kB), 110.4 kB unpacked |
| sha256 | `bb91fd5c6b935354d981341161f092ac0ed66c3cbf1a631fc01c9257add84638` |
| sha1 (npm `shasum`) | `0fe796ff2bb8daf100628b8e7489ee42522fbbce` |
| npm `integrity` | `sha512-/hoM/vC62eCx16Vm7u8gqAuYFrGG8Ag0XEvJIRknGFtXjcpxjz4Oy9GvmGifGAwRiviYWpWkWtPjupeHgwqLOQ==` |
| `dependencies` | `js-yaml` `^4.1.0`, `zod` `^4.6.6` |
| Lifecycle scripts | none (`build`, `test`, `lint`, `typecheck`, `clean` only) |

The hashes are of this build. A tarball packed for the release from another commit, or built with
another TypeScript, has other hashes; the script in section 4 repeats the proof for it.

Its 23 files:

```
package/LICENSE
package/README.md
package/package.json
package/dist/config.d.ts         package/dist/config.d.ts.map       package/dist/config.js        package/dist/config.js.map
package/dist/history.d.ts        package/dist/history.d.ts.map      package/dist/history.js       package/dist/history.js.map
package/dist/index.d.ts          package/dist/index.d.ts.map        package/dist/index.js         package/dist/index.js.map
package/dist/types.d.ts          package/dist/types.d.ts.map        package/dist/types.js         package/dist/types.js.map
package/dist/user-config.d.ts    package/dist/user-config.d.ts.map  package/dist/user-config.js   package/dist/user-config.js.map
```

For comparison, 0.1.2 from the registry (`npm pack @opena2a/shared@0.1.2`; 11,173 bytes, sha256
`de82474051cfe68c6cb8337ebd6d2e7cdf33b9784d9f8b1cbd11c4c315388330`, the `integrity` the registry
lists) has 26 files: the same 20 under `dist`, plus four compiled test files
(`dist/user-config.test.js`, `.js.map`, `.d.ts`, `.d.ts.map`) that 0.1.4 leaves out, and no
`LICENSE`, which 0.1.4 adds. It depends on `zod` `^3.24.0` alone.

## 2. Build, lint, tests and consumer audit with the tarball in the registry's place

```bash
npm run proof:shared-tarball -- <dir>/opena2a-shared-0.1.4.tgz
```

The script puts the tarball where the registry's package is without editing anything: a stand-in
registry on 127.0.0.1 forwards every request to the real registry and adds 0.1.4, as `latest`, to
the answer for `@opena2a/shared`. Each install below runs with `npm_config_registry` set to the
stand-in, so `^0.1.0` resolves 0.1.4 as it will the minute 0.1.4 is published. The clean copy is a
clone of the commit with `package-lock.json` removed, because a consumer has no lockfile of ours.
(An `overrides` entry cannot do this for a package that is a direct dependency: npm refuses it
with `EOVERRIDE`.)

Its output, with the scratch directory written as `<scratch>`, and with vitest's blank and timing
lines and the two header lines that name the commit and the registry left out (both are in the
table above):

```
Tarball:   opena2a-shared-0.1.4.tgz (@opena2a/shared@0.1.4)
  size:    30126 bytes, 23 files
  sha256:  bb91fd5c6b935354d981341161f092ac0ed66c3cbf1a631fc01c9257add84638
  depends: {"js-yaml":"^4.1.0","zod":"^4.6.6"}

[pass] install: `npm install --ignore-scripts --no-audit --no-fund` exited 0 in 8s
  the stand-in was asked for @opena2a/shared 0 time(s) and served the tarball 0 time(s)
  build tree: holds no @opena2a/shared. Nothing in it asks for the package, so the tarball is not installed.
[pass] build: `npm run build` exited 0 in 1s
[pass] lint: `npm run lint` exited 0 in 1s
[pass] tests: `npx vitest run --testTimeout=30000 --exclude src/telemetry-exit-cap.test.ts` exited 0 in 237s
       Test Files  79 passed (79)
            Tests  2387 passed | 4 skipped (2391)

CANDIDATE consumer tree: this commit, packed (ai-trust-0.7.6.tgz)
  consumer install: holds no @opena2a/shared. Nothing in it asks for the package, so the tarball is not installed.
[pass] audit:consumer (CANDIDATE): `npm run audit:consumer -- --target <scratch>/ai-trust-0.7.6.tgz` exited 0 in 7s
  the stand-in was asked for @opena2a/shared 0 time(s) and served the tarball 0 time(s)
      Consumer resolution: 0 critical, 0 high, 0 moderate, 0 low

PUBLISHED consumer tree: ai-trust@0.7.6 of the registry
  consumer install: node_modules/@opena2a/shared is @opena2a/shared@0.1.4, the tarball
  consumer install: ai-trust@0.7.6 asks for @opena2a/shared@^0.1.0
  consumer install: hackmyagent@0.23.11 asks for @opena2a/shared@^0.1.0
  consumer install: ai-trust@0.2.25 asks for @opena2a/shared@^0.1.0
  consumer install: hackmyagent@0.17.11 asks for @opena2a/shared@^0.1.0
  consumer install: require("@opena2a/shared") from ai-trust loads: 27 exports, version 0.1.4
[FAIL] audit:consumer (PUBLISHED): `npm run audit:consumer` exited 1 in 7s
  the stand-in was asked for @opena2a/shared 1 time(s) and served the tarball 0 time(s)
      Consumer resolution: 0 critical, 0 high, 0 moderate, 0 low
[FAIL] audit:consumer (PUBLISHED, the registry as it is): `npm run audit:consumer` exited 1 in 5s
      Consumer resolution: 0 critical, 4 high, 0 moderate, 0 low
  cleared by the tarball: Unlisted high advisory in the consumer tree: GHSA-mrhx-c7xc-m3w5 (via zod).
  remains, with or without the tarball: Nested copy of `hackmyagent` in the consumer tree: 0.17.11 at node_modules/hackmyagent/node_modules/hackmyagent.
  remains, with or without the tarball: Nested copy of `ai-trust` in the consumer tree: 0.2.25 at node_modules/hackmyagent/node_modules/ai-trust.
  remains, with or without the tarball: Deprecated package in the consumer tree: `hackmyagent` 0.23.11 at node_modules/hackmyagent, 0.17.11 at node_modules/hackmyagent/node_modules/hackmyagent.

RESULT: ai-trust is safe to resolve @opena2a/shared 0.1.4
```

The audit step of the published tree served the tarball 0 times because npm had kept the file
from the consumer install just before it; that install's lockfile is the one read back in the
`consumer install` lines.

### Results

| Step | Tree | Result |
| --- | --- | --- |
| `npm install` by range, no lockfile | `main` + this change | exit 0; no `@opena2a/shared` in the tree |
| `npm run build` | same | exit 0 |
| `npm run lint` | same | exit 0 |
| `npx vitest run --testTimeout=30000 --exclude src/telemetry-exit-cap.test.ts` | same | exit 0; 79 files and 2387 tests pass, 4 skipped |
| `npm run audit:consumer -- --target <packed>` | CANDIDATE: `main` + this change, packed | exit 0; 0 critical, 0 high, 0 moderate, 0 low; no `@opena2a/shared` in the tree |
| `npm run audit:consumer` | PUBLISHED: `ai-trust@0.7.6`, with 0.1.4 | exit 1; 0 critical, 0 high, 0 moderate, 0 low; three failures, none an advisory |
| `npm run audit:consumer` | PUBLISHED: `ai-trust@0.7.6`, registry as it is (0.1.2) | exit 1; 0 critical, 4 high; the same three failures and GHSA-mrhx-c7xc-m3w5 |

### Advisories that remain

- **CANDIDATE tree: none.** It passes the gate.
- **PUBLISHED tree with 0.1.4: none.** `npm audit --omit=dev` on that tree reports no advisory at
  any severity. On the registry as it is, it reports GHSA-mrhx-c7xc-m3w5 on `zod` 3.25.76
  (affected range `<4.6.6`), counted as four high entries: `zod` itself, `@opena2a/shared`, which
  asks for `zod` `^3.24.0`, and `ai-trust` and `hackmyagent`, which ask for `@opena2a/shared`.
  With 0.1.4 the tree's one copy of `zod` is 4.6.7.

The published tree still fails the gate with 0.1.4, for three reasons that are there with or
without it and that do not come through `@opena2a/shared`: a nested `hackmyagent` 0.17.11, a
nested `ai-trust` 0.2.25, and the deprecation notice of `hackmyagent` 0.23.11 and 0.17.11. They
come from the `hackmyagent` 0.23.11 that `ai-trust@0.7.6` pins, and a release of the shared
package cannot change them. So publishing 0.1.4 takes the advisory out of the published tree, and
does not by itself turn the published-tree check green; that needs a release of ai-trust from
`main`, whose own tree (the CANDIDATE row) passes.

### What else moves in the published tree

The two resolved trees of `ai-trust@0.7.6` were compared entry by entry. Both hold 136 packages.
Two entries differ: `@opena2a/shared` 0.1.2 → 0.1.4 and `zod` 3.25.76 → 4.6.7. `js-yaml`, which
0.1.4 newly asks for, is already there at 4.3.3 through `hackmyagent`.

`zod` is one shared copy, so it also moves for the two other packages that ask for it, both under
`hackmyagent@0.23.11` and both inside the ranges they declare: `@modelcontextprotocol/sdk` 1.32.3
(`^3.25 || ^4.0`) and `zod-to-json-schema` 3.25.2 (peer `^3.25.28 || ^4`). `hackmyagent`'s own
code does not load `zod`. Run in each tree on the same small directory,
`hackmyagent secure . --format json --no-contribute --no-registry --static-only` exits 0 with the
same score (98) and the same single failed check (`GIT-001`).

Not measured: `hackmyagent` 0.23.11's MCP-related commands under `zod` 4.6.7 beyond that one
scan, and the scanner's deep scan.

## 3. Where ai-trust uses the package, and what 0.1.4 changes there

### At `main` (`76b288d`): nowhere

`package.json` names the package in no dependency list, `package-lock.json` has no entry for it,
and nothing under `src/` or `scripts/` requires or imports it. Two tests in
`src/telemetry/opt-in.test.ts` hold that in place ("nothing under src/ requires or imports
@opena2a/shared", "package.json names @opena2a/shared in no dependency list"). The name still
appears in these places, none of which loads the package, so 0.1.4 changes nothing for any of them:

| Place | What it is |
| --- | --- |
| `src/telemetry/opt-in.ts:214`, `:237`, `:240` | comments on the file format and tip threshold ai-trust shares with the package |
| `src/telemetry/opt-in.test.ts:86`–`:473` | comments, test names, tests that write `config.json` in the shape 0.1.2 left it, and the two tests named above |
| `src/contribution-decision-table.test.ts:342` | a comment |
| `src/consumer-deprecations.test.ts:49`, `:82` | the string `node_modules/@opena2a/shared` in a lockfile fixture and in a test of name parsing |
| `CHANGELOG.md` | the entries on dropping the package and on `hackmyagent` 0.34.0 |

### In `ai-trust@0.7.6` and at `de3338c`: one place, six functions

| Place | Use |
| --- | --- |
| `dist/telemetry/opt-in.js:27` of 0.7.6 (`src/telemetry/opt-in.ts:45` at `de3338c`) | `require("@opena2a/shared")` inside a `try`, only when `OPENA2A_HOME` is unset or empty; takes `isContributeEnabled`, `setContributeEnabled`, `incrementScanCount`, `getScanCount`, `shouldPromptContribute`, `dismissContributePrompt`. If the require throws or one of the five required functions is missing, ai-trust uses its own code. |
| `src/telemetry/opt-in.test.ts:100` at `de3338c` | loads the package to call `incrementScanCount` and `shouldPromptContribute` |
| `src/utils/registry-client.test.ts:252` at `de3338c` | the name in a list of expected dependencies; does not load it |

For those six functions 0.1.4 changes nothing that 0.7.6 can reach:

- Their declarations in `dist/user-config.d.ts` are the same in both versions.
- The compiled code of the six is the same. The one difference under them is `getUserConfigDir()`,
  which in 0.1.4 returns `OPENA2A_HOME` when that is set to a non-blank value and `~/.opena2a`
  otherwise, where 0.1.2 always returns `~/.opena2a`. ai-trust calls the package only when
  `OPENA2A_HOME` is unset or empty, and then both versions return `~/.opena2a`.
- Driven on both versions with a fresh home directory for each of 12 starting `config.json` files
  (no file, `{}`, a saved yes, a saved no, the string `"yes"`, scan counts 9, 10 and 12 with an old
  dismissal, text that is not JSON, `null`, `[]`, and a `contribute` and `telemetry` that are not
  objects), the same 14 calls return the same values and leave the same file after each save, time
  stamps aside.
- At `de3338c`, with the tarball installed in place of 0.1.2 and no lockfile (`zod` 4.6.7,
  `hackmyagent` 0.33.2): `npm run build` and `npm run lint` exit 0, and
  `npx vitest run --testTimeout=30000 --exclude src/telemetry-exit-cap.test.ts` gives
  exit 0: 78 files and 2362 tests pass, 4 skipped. That suite includes the tests that
  load the package and call it.
- In a consumer install of `ai-trust@0.7.6` with 0.1.4, `require("@opena2a/shared")` from
  ai-trust's directory loads and gives 27 exports.

### Public exports, 0.1.2 against the tarball

Compared from `dist/index.d.ts`, the `.d.ts` file of each module, and `Object.keys(require(...))`
of each version.

**Removed: none.** Every one of the 20 runtime exports and 11 types of 0.1.2 is in 0.1.4.

**Added (7 functions, 4 types):**

| Export | Module | Kind |
| --- | --- | --- |
| `readProjectConfig(startDir?)` | `config` | function; returns `ProjectConfigRead` |
| `ProjectConfigRead` | `config` | type: `{ status: 'none' }`, `{ status: 'loaded', file, config }` or `{ status: 'invalid', file, member, message }` |
| `getProjectStoreKey(projectPath)`, `getProjectStoreDir(projectPath)` | `user-config` | functions; return `string` |
| `recordSharedScan(share)`, `recordLookups(answered, withSharedScans)`, `getLastSharedScan(packageName)`, `getSharingSummary()` | `history` | functions |
| `SharedScan`, `LookupCounts`, `SharingSummary` | `history` | types |

**Changed type:**

| Export | Change | Used by ai-trust |
| --- | --- | --- |
| `projectConfigSchema` | a `zod` 4 schema where 0.1.2 has a `zod` 3 one: `ZodObject<…, z.core.$strip>`, `ZodEnum<{…}>` and `ZodArray<ZodString>` in place of the `zod` 3 forms with `"strip"`, `ZodTypeAny` and `"many"` | no |
| `ScanHistory` | three optional members added: `shared?`, `sharedCount?`, `lookups?` | no |

`ProjectConfig`, inferred from the schema, has the same members in both. `types.d.ts` is identical.

**Changed behaviour:**

| Export | Change | Used by ai-trust |
| --- | --- | --- |
| `getUserConfigDir()`, and through it `getUserConfigPath()`, `loadUserConfig()`, `saveUserConfig()` and every function that reads or saves the user config | follows `OPENA2A_HOME` when it is set to a non-blank value | the six functions above, and only with `OPENA2A_HOME` unset or empty, where nothing changes |
| `loadProjectConfig()` | also looks for `opena2a.config.json`, after the three names 0.1.2 knows; reads `.opena2a.yaml` and `.opena2a.yml` as YAML (`js-yaml`, core schema), where 0.1.2 parsed them as JSON and passed over a file that was not JSON | no |
| `loadScanHistory()` | a history file holding `null`, a list or a bare value reads as an empty history, and a missing or non-list `entries` reads as `[]`; 0.1.2 returned what the file held | no |
| loading the package | `require("@opena2a/shared")` now also loads `js-yaml`, and `zod` 4 in place of `zod` 3 | yes: it loads, see above |

No removed or changed export is one ai-trust uses in a way the change reaches, so the comparison
has no finding.

## 4. Repeating the proof

```bash
npm run proof:shared-tarball -- <path-to-tarball>
```

`scripts/proof-shared-tarball.mjs` repeats section 2 for any tarball `npm pack` wrote, of this
package or of another one ai-trust resolves by range. It changes no file of the checkout, exits 0
with `RESULT: ai-trust is safe to resolve <name> <version>`, 1 with
`RESULT: ai-trust is NOT safe to resolve <name> <version>: <reason>`, and 2, with no result line,
when the arguments or the tarball cannot be read. The build, the lint, the tests and the CANDIDATE
audit must each pass outright. The PUBLISHED tree, which is already shipped, is held to what the
tarball adds: when it holds the tarball's package, the gate is run on it twice, with the tarball
and on the registry as it is, and a failure line that appears only with the tarball counts against
it. `src/proof-shared-tarball.test.ts` covers the argument handling.

Sections 1 and 3 are not part of the script: the tarball is built by hand from the package's
repository, and the export comparison is read from the two versions' declaration files.

RESULT: ai-trust is safe to resolve @opena2a/shared 0.1.4
