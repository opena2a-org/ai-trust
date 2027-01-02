/**
 * Every test file that starts a program, and why it still does.
 *
 * A test that starts the built CLI as a child process only to read what it
 * prints, or its exit code, costs a whole process for what the worker can do
 * itself (test-support/cli-in-process.ts). The ledger below has one row for
 * every test file under src/ with a place that starts a program, and says
 * for each row what the programs are and why they are programs. This test
 * walks every test file and holds it to its row: a file that starts a program
 * and has no row fails, a row whose count of places is not the file's fails,
 * and one of the ten files that start the most programs fails when its row
 * gives no reason of its own.
 *
 * The reasons:
 *   process  what the test pins is the process itself: a signal, how it
 *            exits, which stream a line goes to, stdin or a terminal, a
 *            temporary folder it leaves or removes.
 *   scan     every child run goes on to download or scan, and starts npm or
 *            the scanner as programs of its own.
 *   script   the program started is a script of this repository, or a step
 *            of a workflow, and is the thing under test.
 *   product  the test calls the product inside the worker; the programs are
 *            the ones the product starts (a stand-in npm or pip on PATH) and
 *            the tools that pack a fixture.
 *   kept     the cases that only read output run inside the worker, and the
 *            child runs left are the end-to-end run of each command or
 *            behaviour. Such a file calls runCliInProcess.
 *   outside  not one of the ten files that start the most programs: left as
 *            it was, and not read for this ledger beyond what it starts.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(__dirname, "..");
const SELF = "src/child-run-ledger.test.ts";

type Why = "process" | "scan" | "script" | "product" | "kept" | "outside";

interface Row {
  /** Places in the file's text that start a program. */
  places: number;
  /** What those places start. */
  starts: string;
  why: Why[];
  /** One of the ten files that start the most programs in a run. */
  ten?: true;
}

const LEDGER: Record<string, Row> = {
  // --- the ten files that start the most programs ------------------------
  "src/scanner/hma-saved-state.test.ts": {
    ten: true,
    places: 2,
    starts: "npm pack once; the CLI with the real scanner, once per cell",
    why: ["scan"],
  },
  "src/commands/check-target-table.test.ts": {
    ten: true,
    places: 2,
    starts: "npm pack once; the CLI for the two cells of each row without --no-scan",
    why: ["scan", "kept"],
  },
  "src/contribution-decision-table.test.ts": {
    ten: true,
    places: 2,
    starts: "npm pack once; the CLI scanning a package, stdin a terminal or not, once per cell",
    why: ["scan", "process"],
  },
  "src/docs-capture.test.ts": {
    ten: true,
    places: 2,
    starts: "the docs:capture script; git, in work trees the cases commit to",
    why: ["script"],
  },
  "src/ci-gate.test.ts": {
    ten: true,
    places: 2,
    starts: "bash, with the shell of a workflow step, once per input",
    why: ["script"],
  },
  "src/registry-answer-rendering.test.ts": {
    ten: true,
    places: 1,
    starts: "the CLI, for the cases about bytes that reach a terminal and one run per command",
    why: ["kept"],
  },
  "src/scanner/downloader.test.ts": {
    ten: true,
    places: 4,
    starts: "tar, once for the archive every case reads and once for each of three other packages",
    why: ["product"],
  },
  "src/help-telemetry-state.test.ts": {
    ten: true,
    places: 1,
    starts: "the CLI, one run per command and per saved choice written by a run",
    why: ["kept"],
  },
  "src/consumer-target-mode.test.ts": {
    ten: true,
    places: 1,
    starts: "the consumer-resolution gate script, once per case",
    why: ["script"],
  },
  "src/help-docs-url.test.ts": {
    ten: true,
    places: 1,
    starts: "the CLI once, for the root --help",
    why: ["kept"],
  },

  // --- files this change moved cases of, outside the ten ------------------
  "src/telemetry-json.test.ts": { places: 1, starts: "the CLI, one run per telemetry action", why: ["kept"] },
  "src/registry-url-option.test.ts": { places: 1, starts: "the CLI, one run per command", why: ["kept"] },
  "src/cli-in-process.test.ts": {
    places: 1,
    starts: "the CLI, to hold a run inside the worker to a child's output",
    why: ["kept"],
  },

  // --- the rest ------------------------------------------------------------
  "src/check-scan-path-json.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/check-scan-path-large-error.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/check-scan-path-masks-secrets.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/check-scan-path-scanner-failure.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/check-scan-path-tmpdir.test.ts": { places: 3, starts: "the CLI; chmod", why: ["outside"] },
  "src/check-scanner-unavailable-json.test.ts": { places: 1, starts: "the CLI from a copy of the install", why: ["outside"] },
  "src/check-signal-cleanup.test.ts": { places: 2, starts: "tar; the CLI from a copy of the install", why: ["outside"] },
  "src/cli-output-conventions.test.ts": { places: 1, starts: "node with the CLI", why: ["outside"] },
  "src/commands/check.test.ts": { places: 2, starts: "jq, with a filter the docs give, when jq is on PATH", why: ["outside"] },
  "src/contribution-bodies.test.ts": { places: 2, starts: "npm pack once; the CLI with the real scanner, once per cell", why: ["outside"] },
  "src/contribution-queue-backlog.test.ts": { places: 2, starts: "npm pack; the CLI", why: ["outside"] },
  "src/contribution-queue-registry.test.ts": { places: 1, starts: "node with an inline module", why: ["outside"] },
  "src/corpus-harness.test.ts": { places: 2, starts: "the corpus harness script", why: ["outside"] },
  "src/doc-citations.test.ts": { places: 1, starts: "git ls-files", why: ["outside"] },
  "src/docs-examples.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/docs-links.test.ts": { places: 1, starts: "a docs script", why: ["outside"] },
  "src/docs-samples.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/foreign-voice.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/no-registry.test.ts": { places: 2, starts: "npm pack once; the CLI, once per cell", why: ["outside"] },
  "src/proof-shared-tarball.test.ts": { places: 2, starts: "tar; the proof:shared-tarball script", why: ["outside"] },
  "src/readme-short-form.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/recording-sidecar.test.ts": { places: 1, starts: "bash with the render script", why: ["outside"] },
  "src/scan-ping-exit.test.ts": { places: 2, starts: "npm pack; the CLI", why: ["outside"] },
  "src/tape-commands.test.ts": { places: 1, starts: "the CLI, for --help", why: ["outside"] },
  "src/telemetry-exit-cap.test.ts": { places: 2, starts: "the CLI", why: ["outside"] },
  "src/unasked-check-sends-nothing.test.ts": { places: 2, starts: "npm pack once; the CLI with the real scanner, once per cell", why: ["outside"] },
  "src/usage-do-not-track.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
  "src/version-stream-split.test.ts": { places: 1, starts: "the CLI", why: ["outside"] },
};

/** A call that starts a program: one of node:child_process's, by its bare name. */
const STARTS_A_PROGRAM = /(^|[^.\w])(spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\(/;
const RUNS_IN_THE_WORKER = /\brunCliInProcess\(/;

function testFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...testFiles(path));
    else if (entry.name.endsWith(".test.ts")) found.push(relative(ROOT, path).split("\\").join("/"));
  }
  return found.sort();
}

function linesMatching(file: string, pattern: RegExp): number {
  return readFileSync(join(ROOT, file), "utf8")
    .split("\n")
    .filter((line) => pattern.test(line)).length;
}

const FILES = testFiles(join(ROOT, "src")).filter((file) => file !== SELF);

describe("every test file that starts a program says why", () => {
  it("finds the test files", () => {
    expect(FILES.length).toBeGreaterThan(50);
  });

  it.each(FILES)("%s is held to its row", (file) => {
    const places = linesMatching(file, STARTS_A_PROGRAM);
    const row = LEDGER[file];
    if (places === 0) {
      expect(row, "a row for a file that starts no program").toBeUndefined();
      return;
    }
    expect(row, `${file} starts a program in ${places} place(s) and has no row in the ledger`).toBeDefined();
    if (!row) return;
    expect(places, "places that start a program").toBe(row.places);
    expect(row.why.length).toBeGreaterThan(0);
    expect(row.starts).not.toBe("");

    const inWorker = linesMatching(file, RUNS_IN_THE_WORKER) > 0;
    // A file says "kept" exactly when its output-only cases run in the worker.
    expect(row.why.includes("kept"), "the row says the file runs cases in the worker").toBe(inWorker);
    if (row.ten) {
      // One of the ten gives a reason of its own for every program it starts.
      expect(row.why, "one of the ten heaviest files cannot be left as it was").not.toContain("outside");
    } else if (!inWorker) {
      expect(row.why).toEqual(["outside"]);
    }
  });

  it("has no row for a file that is not there, and names ten files as the heaviest", () => {
    expect(Object.keys(LEDGER).filter((file) => !FILES.includes(file))).toEqual([]);
    expect(Object.values(LEDGER).filter((row) => row.ten).length).toBe(10);
  });
});
