/**
 * Whether `check` and `audit` share a scan, for every flag, saved choice,
 * stdin and CI setting.
 *
 * Each cell runs the built `dist/index.js` with its own HOME against one
 * local server that plays both registries, so nothing leaves the machine:
 * the npm registry `npm pack` downloads the package from, and the trust
 * registry, which has no data for the package (so both commands scan it) and
 * captures every request sent to it. `check` scans the package by name;
 * `audit` scans it from a package.json with `--scan-missing`.
 *
 * Inputs: the flag (`--contribute`, `--no-contribute`, none); the saved
 * choice in ~/.opena2a/config.json (no file, `true`, `false`, `"true"`,
 * `"false"`, a file that is not JSON), each value saved with a `decidedAt`
 * as `ai-trust config contribute` saves one; stdin a terminal or not; CI set
 * or unset. Both commands ask `process.stdin.isTTY` whether stdin is a
 * terminal, so a terminal is a preload that sets it, and a prompt is
 * answered "y".
 *
 * The cell where `audit` asks is run again with each other answer: Enter
 * alone, "once", "n", and a reply that is none of them (ANSWER_TABLE).
 *
 * Per cell: whether a prompt appeared, the events that reached the registry,
 * the config file after the run, and the lines printed about sharing (stderr
 * without the scan progress lines).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  packedPackage,
  runEnv,
  startLocalRegistry,
  type LocalRegistry,
  type RecordedRequest,
} from "../scripts/lib/contribution-harness.js";
import { runCores } from "../test-support/run-cores";
import { shellArg } from "./utils/shell-arg.js";

const CLI_PATH = resolve(__dirname, "../dist/index.js");
const PACKAGE = "decision-table-fixture-pkg";
/** The time every seeded config value carries; any other time was written by the run. */
const SEEDED_AT = "2026-01-01T00:00:00.000Z";

type CommandName = "check" | "audit";
type Flag = "--contribute" | "--no-contribute" | "none";
type Saved = "absent" | "true" | "false" | '"true"' | '"false"' | "invalid";
type Stdin = "terminal" | "pipe";
type Ci = "CI" | "no CI";
/** The line typed at a prompt; "" is Enter alone. */
type Reply = "y" | "" | "once" | "n" | "maybe";

const COMMANDS: CommandName[] = ["check", "audit"];
const FLAGS: Flag[] = ["--contribute", "--no-contribute", "none"];
const SAVED: Saved[] = ["absent", "true", "false", '"true"', '"false"', "invalid"];
const STDINS: Stdin[] = ["terminal", "pipe"];
const CIS: Ci[] = ["CI", "no CI"];

interface Observed {
  /** A yes/no question appeared. */
  prompt: boolean;
  /** Event types and requests that reached the registry, sorted. */
  sent: string[];
  /** The config file after the run (times other than SEEDED_AT read <run>), or null when there is none. */
  config: string | null;
  /** stderr lines about sharing: no blank lines, no scan progress lines. */
  lines: string[];
}

interface Cell {
  command: CommandName;
  flag: Flag;
  saved: Saved;
  stdin: Stdin;
  ci: Ci;
  /** The answer to a prompt; "y" when left out. */
  reply?: Reply;
}

function cellKey(c: Cell): string {
  const key = `${c.command} | ${c.flag} | saved ${c.saved} | ${c.stdin} | ${c.ci}`;
  return c.reply === undefined ? key : `${key} | answer ${JSON.stringify(c.reply)}`;
}

const CELLS: Cell[] = [];
for (const command of COMMANDS)
  for (const flag of FLAGS)
    for (const saved of SAVED)
      for (const stdin of STDINS)
        for (const ci of CIS) CELLS.push({ command, flag, saved, stdin, ci });

/** `audit` on a terminal with no flag: the cell that asks, once per other answer. */
const ANSWER_CELLS: Cell[] = [];
for (const saved of ["absent", "invalid"] as Saved[])
  for (const reply of ["", "once", "n", "maybe"] as Reply[])
    ANSWER_CELLS.push({ command: "audit", flag: "none", saved, stdin: "terminal", ci: "no CI", reply });
const ALL_CELLS: Cell[] = [...CELLS, ...ANSWER_CELLS];

function savedFile(saved: Saved): string | null {
  switch (saved) {
    case "absent":
      return null;
    case "invalid":
      return '{"contribute":';
    default:
      return `{"contribute":{"enabled":${saved},"decidedAt":"${SEEDED_AT}"}}\n`;
  }
}

let scratch: string;
let registry: LocalRegistry;
let manifestPath: string;
let ttyPreload: string;
const observed = new Map<string, Observed>();

/**
 * What the table lists of the requests sent to the trust registry under one
 * cell prefix, or under none: the type of each event and the other requests.
 * The lookups are not listed.
 */
function sentTo(cell: string | undefined): string[] {
  return registry.requests.filter((r) => r.cell === cell && !r.download).flatMap(sentEntries);
}

function sentEntries({ method, path, body }: RecordedRequest): string[] {
  switch (`${method} ${path}`) {
    case "GET /api/v1/trust/query":
    case "POST /api/v1/trust/batch":
      return [];
    case "POST /api/v1/contribute":
      try {
        const events = (JSON.parse(body) as { events?: { type?: string }[] }).events ?? [];
        return events.map((e) => `contribute ${e.type}`);
      } catch {
        return ["contribute (not JSON)"];
      }
    case "POST /api/v1/trust/publish":
      return ["publish"];
    default:
      return [`${method} ${path}`];
  }
}

function cellEnv(home: string, ci: Ci): NodeJS.ProcessEnv {
  const env = runEnv(home, registry.baseUrl);
  if (ci === "CI") env.CI = "true";
  return env;
}

function normalizeConfig(text: string): string {
  return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (t) =>
    t === SEEDED_AT ? t : "<run>",
  );
}

function sharingLines(stderr: string): string[] {
  return stderr
    // A prompt's question is not followed by a newline: the answer is read
    // from stdin, which is not echoed here.
    .replace(/\[y\/N\/once\] /g, "[y/N/once]\n")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "" && !/^\s*Scanning\b/.test(l));
}

function runCell(cell: Cell, index: number): Promise<Observed> {
  const prefix = `c${index}`;
  const home = join(scratch, "cells", prefix);
  mkdirSync(join(home, ".opena2a"), { recursive: true });
  const seeded = savedFile(cell.saved);
  const configPath = join(home, ".opena2a", "config.json");
  if (seeded !== null) writeFileSync(configPath, seeded);

  const registryUrl = `${registry.baseUrl}/${prefix}`;
  const flagArgs = cell.flag === "none" ? [] : [cell.flag];
  const commandArgs =
    cell.command === "check"
      ? ["check", PACKAGE, "--no-deep"]
      : ["audit", manifestPath, "--scan-missing", "--no-deep"];
  const nodeArgs = cell.stdin === "terminal" ? ["--require", ttyPreload] : [];

  return new Promise((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      [...nodeArgs, CLI_PATH, ...commandArgs, ...flagArgs, "--json", "--registry-url", registryUrl],
      { cwd: home, env: cellEnv(home, cell.ci), stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", () => {
      // The scan ran: stdout is the scan's JSON.
      if (!stdout.trim().startsWith("{") && !stdout.trim().startsWith("[")) {
        reject(new Error(`${cellKey(cell)}: no JSON on stdout\n${stdout}\n${stderr}`));
        return;
      }
      resolveRun({
        prompt: /\[y\/N\/once\]/.test(stderr),
        sent: sentTo(prefix).sort(),
        config: existsSync(configPath) ? normalizeConfig(readFileSync(configPath, "utf-8")) : null,
        lines: sharingLines(stderr),
      });
    });
    // The answer to a prompt; read only when a prompt asks for it.
    child.stdin.end(`${cell.reply ?? "y"}\n`);
  });
}

async function runAll(concurrency: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < ALL_CELLS.length) {
      const index = next++;
      observed.set(cellKey(ALL_CELLS[index]), await runCell(ALL_CELLS[index], index));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}

beforeAll(async () => {
  if (!existsSync(CLI_PATH)) return;
  scratch = mkdtempSync(join(tmpdir(), "ai-trust-decision-"));
  registry = await startLocalRegistry();

  // The package the local npm registry serves, packed from two files.
  const source = join(scratch, "source");
  mkdirSync(source);
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: PACKAGE, version: "1.0.0" }));
  writeFileSync(join(source, "index.js"), "module.exports = 1;\n");
  const packedTo = join(scratch, "packed");
  mkdirSync(packedTo);
  execFileSync("npm", ["pack", "--pack-destination", packedTo], {
    cwd: source,
    env: cellEnv(join(scratch, "pack-home"), "no CI"),
    stdio: "pipe",
  });
  registry.serve(packedPackage(source, packedTo));

  // The dependency file `audit` reads.
  const project = join(scratch, "project");
  mkdirSync(project);
  manifestPath = join(project, "package.json");
  writeFileSync(
    manifestPath,
    JSON.stringify({ name: "project", version: "1.0.0", dependencies: { [PACKAGE]: "1.0.0" } }),
  );

  ttyPreload = join(scratch, "stdin-terminal.cjs");
  writeFileSync(ttyPreload, "process.stdin.isTTY = true;\n");

  // Eight cells at a time, or fewer when the run may use fewer cores
  // (test-support/run-cores.ts).
  await runAll(Math.min(8, runCores()));
}, 900000);

afterAll(async () => {
  await registry?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

// What reached the registry, as captured. A scan shared with --contribute
// sends its summary whatever the saved choice is (#123).
const NONE: string[] = [];
const PING_SUMMARY_AND_PUBLISH = ["contribute scan_ping", "contribute scan_result", "publish"];
const SUMMARY_AND_PUBLISH = ["contribute scan_result", "publish"];

// The lines printed about sharing.
/** What `audit` prints before the question, and the question. */
const BEFORE_THE_QUESTION = [
  "  You just scanned 1 package(s) with no community trust data.",
  "  Sharing sends, for each package: its name, version and ecosystem; its score, maximum score and verdict; the project type; the counts of checks run, passed and failed by severity; for each check the scanner lists, its ID, pass or fail, severity, category and attack class; the tool name and version; and the times of the scan and of the upload. No file path, source code or finding text is sent.",
  "  y: sends them with a contributor token, a hash of the hostname, the username and a random salt kept on this machine, and saves a yes in ~/.opena2a/config.json, which turns sharing on for later scans by ai-trust, hackmyagent and opena2a-cli on this machine.",
  "  once: sends this run's scans without that token and saves no choice.",
  "  n: sends nothing and saves a no in the same file, so audit does not ask again.",
  "  Enter: sends nothing and saves no choice.",
  "  What comes back: nothing to this run. The registry uses shared scans to calculate the trust scores it gives for these packages.",
];
const QUESTION = "Share these scans with the community? [y/N/once]";
/** The answer "y". */
const ASKED = [
  ...BEFORE_THE_QUESTION,
  QUESTION,
  "  Sharing is on for ai-trust, hackmyagent and opena2a-cli. Turn it off: ai-trust config contribute off",
];
const ASKED_ONCE = [...BEFORE_THE_QUESTION, QUESTION, "  No choice is saved."];
const ASKED_NO = [...BEFORE_THE_QUESTION, QUESTION];
const ASKED_ENTER = [...BEFORE_THE_QUESTION, QUESTION, "  Nothing is sent and no choice is saved."];
/** Stands for the package.json `audit` read, as a shell word; see expectedFor. */
const MANIFEST = "<manifest>";
const HOW_TO_SHARE = [
  "  1 package(s) scanned for the first time. Share with the community:",
  `    ai-trust audit ${MANIFEST} --scan-missing --contribute`,
];

/** The seeded contribute section of each saved value, which a run that saves no choice leaves as it is. */
const seeded = (enabled: unknown) => ({ enabled, decidedAt: SEEDED_AT });
/** A yes saved in the run with no contribute section in the file. */
const SAVED_YES = { enabled: true, consentedAt: "<run>", consentVersion: "1.0", decidedAt: "<run>" };
/** A yes saved in the run over a seeded section, whose two keys keep their places. */
const SAVED_YES_OVER_SEEDED = {
  enabled: true,
  decidedAt: "<run>",
  consentedAt: "<run>",
  consentVersion: "1.0",
};

/**
 * The config file as ai-trust saves it: the keys the file held and the ones
 * the run set, and nothing else. Before ai-trust kept the store itself, each
 * save also filled in the defaults of @opena2a/shared (`version`, `registry`,
 * `llm`, `preferences`, and `contribute` and `telemetry` keys never set).
 */
function storeFile(contribute: Record<string, unknown> | null, scanCount: number): string {
  return (
    JSON.stringify({ ...(contribute ? { contribute } : {}), telemetry: { scanCount } }, null, 2) +
    "\n"
  );
}

/**
 * Observed for each command, flag, saved choice and stdin; CI set or unset
 * gives the same result in every cell. The bundled scanner runs with a home
 * of its own and writes nothing to the config file, so a scan count of 1 is
 * ai-trust's own count, and savedFile(...) is the file as the cell seeded it,
 * which nothing in the run wrote.
 */
type Row = [CommandName, Flag, Saved, Stdin, boolean, string[], string | null, string[]];
const TABLE: Row[] = [
  // command, flag, saved, stdin, prompt, reached the registry, config after, lines
  ["check", "--contribute", "absent", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["check", "--contribute", "absent", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["check", "--contribute", "true", "terminal", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["check", "--contribute", "true", "pipe", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["check", "--contribute", "false", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded(false), 1), []],
  ["check", "--contribute", "false", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded(false), 1), []],
  ["check", "--contribute", "\"true\"", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("true"), 1), []],
  ["check", "--contribute", "\"true\"", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("true"), 1), []],
  ["check", "--contribute", "\"false\"", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("false"), 1), []],
  ["check", "--contribute", "\"false\"", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("false"), 1), []],
  ["check", "--contribute", "invalid", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["check", "--contribute", "invalid", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["check", "--no-contribute", "absent", "terminal", false, NONE, storeFile(null, 1), []],
  ["check", "--no-contribute", "absent", "pipe", false, NONE, storeFile(null, 1), []],
  ["check", "--no-contribute", "true", "terminal", false, NONE, storeFile(seeded(true), 1), []],
  ["check", "--no-contribute", "true", "pipe", false, NONE, storeFile(seeded(true), 1), []],
  ["check", "--no-contribute", "false", "terminal", false, NONE, storeFile(seeded(false), 1), []],
  ["check", "--no-contribute", "false", "pipe", false, NONE, storeFile(seeded(false), 1), []],
  ["check", "--no-contribute", "\"true\"", "terminal", false, NONE, storeFile(seeded("true"), 1), []],
  ["check", "--no-contribute", "\"true\"", "pipe", false, NONE, storeFile(seeded("true"), 1), []],
  ["check", "--no-contribute", "\"false\"", "terminal", false, NONE, storeFile(seeded("false"), 1), []],
  ["check", "--no-contribute", "\"false\"", "pipe", false, NONE, storeFile(seeded("false"), 1), []],
  ["check", "--no-contribute", "invalid", "terminal", false, NONE, storeFile(null, 1), []],
  ["check", "--no-contribute", "invalid", "pipe", false, NONE, storeFile(null, 1), []],
  ["check", "none", "absent", "terminal", false, NONE, storeFile(null, 1), []],
  ["check", "none", "absent", "pipe", false, NONE, storeFile(null, 1), []],
  ["check", "none", "true", "terminal", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["check", "none", "true", "pipe", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["check", "none", "false", "terminal", false, NONE, storeFile(seeded(false), 1), []],
  ["check", "none", "false", "pipe", false, NONE, storeFile(seeded(false), 1), []],
  ["check", "none", "\"true\"", "terminal", false, NONE, storeFile(seeded("true"), 1), []],
  ["check", "none", "\"true\"", "pipe", false, NONE, storeFile(seeded("true"), 1), []],
  ["check", "none", "\"false\"", "terminal", false, NONE, storeFile(seeded("false"), 1), []],
  ["check", "none", "\"false\"", "pipe", false, NONE, storeFile(seeded("false"), 1), []],
  ["check", "none", "invalid", "terminal", false, NONE, storeFile(null, 1), []],
  ["check", "none", "invalid", "pipe", false, NONE, storeFile(null, 1), []],
  ["audit", "--contribute", "absent", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["audit", "--contribute", "absent", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["audit", "--contribute", "true", "terminal", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["audit", "--contribute", "true", "pipe", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["audit", "--contribute", "false", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded(false), 1), []],
  ["audit", "--contribute", "false", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded(false), 1), []],
  ["audit", "--contribute", "\"true\"", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("true"), 1), []],
  ["audit", "--contribute", "\"true\"", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("true"), 1), []],
  ["audit", "--contribute", "\"false\"", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("false"), 1), []],
  ["audit", "--contribute", "\"false\"", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(seeded("false"), 1), []],
  ["audit", "--contribute", "invalid", "terminal", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["audit", "--contribute", "invalid", "pipe", false, PING_SUMMARY_AND_PUBLISH,storeFile(null, 1), []],
  ["audit", "--no-contribute", "absent", "terminal", false, NONE, savedFile("absent"), []],
  ["audit", "--no-contribute", "absent", "pipe", false, NONE, savedFile("absent"), []],
  ["audit", "--no-contribute", "true", "terminal", false, NONE, savedFile("true"), []],
  ["audit", "--no-contribute", "true", "pipe", false, NONE, savedFile("true"), []],
  ["audit", "--no-contribute", "false", "terminal", false, NONE, savedFile("false"), []],
  ["audit", "--no-contribute", "false", "pipe", false, NONE, savedFile("false"), []],
  ["audit", "--no-contribute", "\"true\"", "terminal", false, NONE, savedFile("\"true\""), []],
  ["audit", "--no-contribute", "\"true\"", "pipe", false, NONE, savedFile("\"true\""), []],
  ["audit", "--no-contribute", "\"false\"", "terminal", false, NONE, savedFile("\"false\""), []],
  ["audit", "--no-contribute", "\"false\"", "pipe", false, NONE, savedFile("\"false\""), []],
  ["audit", "--no-contribute", "invalid", "terminal", false, NONE, savedFile("invalid"), []],
  ["audit", "--no-contribute", "invalid", "pipe", false, NONE, savedFile("invalid"), []],
  ["audit", "none", "absent", "terminal", true, SUMMARY_AND_PUBLISH, storeFile(SAVED_YES, 1), ASKED],
  ["audit", "none", "absent", "pipe", false, NONE, savedFile("absent"), HOW_TO_SHARE],
  ["audit", "none", "true", "terminal", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["audit", "none", "true", "pipe", false, PING_SUMMARY_AND_PUBLISH, storeFile(seeded(true), 1), []],
  ["audit", "none", "false", "terminal", false, NONE, savedFile("false"), []],
  ["audit", "none", "false", "pipe", false, NONE, savedFile("false"), HOW_TO_SHARE],
  ["audit", "none", "\"true\"", "terminal", true, SUMMARY_AND_PUBLISH, storeFile(SAVED_YES_OVER_SEEDED, 1), ASKED],
  ["audit", "none", "\"true\"", "pipe", false, NONE, savedFile("\"true\""), HOW_TO_SHARE],
  ["audit", "none", "\"false\"", "terminal", true, SUMMARY_AND_PUBLISH, storeFile(SAVED_YES_OVER_SEEDED, 1), ASKED],
  ["audit", "none", "\"false\"", "pipe", false, NONE, savedFile("\"false\""), HOW_TO_SHARE],
  ["audit", "none", "invalid", "terminal", true, SUMMARY_AND_PUBLISH, storeFile(SAVED_YES, 1), ASKED],
  ["audit", "none", "invalid", "pipe", false, NONE, savedFile("invalid"), HOW_TO_SHARE],
];

/**
 * Observed for each other answer to the question, with no file saved and
 * with a file that is not JSON. Enter alone and a reply that is none of y, n
 * and once send nothing and leave the config file as it was. "once" sends
 * the summary and the per-check results and leaves the file as it was: no
 * choice and no scan count. "n" sends nothing and saves the no.
 */
type AnswerRow = [Saved, Reply, string[], string | null, string[]];
/**
 * A no saved in the run with no contribute section in the file: the choice,
 * its mark, and the time of the dismissal that goes with a no. No scan is
 * counted.
 */
const SAVED_NO_FILE =
  JSON.stringify(
    {
      contribute: { enabled: false, consentedAt: null, consentVersion: "1.0", decidedAt: "<run>" },
      telemetry: { contributePromptDismissedAt: "<run>" },
    },
    null,
    2,
  ) + "\n";
const ANSWER_TABLE: AnswerRow[] = [
  // saved, answer, reached the registry, config after, lines
  ["absent", "", NONE, savedFile("absent"), ASKED_ENTER],
  ["absent", "once", SUMMARY_AND_PUBLISH, savedFile("absent"), ASKED_ONCE],
  ["absent", "n", NONE, SAVED_NO_FILE, ASKED_NO],
  ["absent", "maybe", NONE, savedFile("absent"), ASKED_ENTER],
  ["invalid", "", NONE, savedFile("invalid"), ASKED_ENTER],
  ["invalid", "once", SUMMARY_AND_PUBLISH, savedFile("invalid"), ASKED_ONCE],
  ["invalid", "n", NONE, SAVED_NO_FILE, ASKED_NO],
  ["invalid", "maybe", NONE, savedFile("invalid"), ASKED_ENTER],
];

function expectedFor(cell: Cell): Observed {
  if (cell.reply !== undefined) {
    const answerRow = ANSWER_TABLE.find(([saved, reply]) => saved === cell.saved && reply === cell.reply);
    if (!answerRow) throw new Error(`no row for ${cellKey(cell)}`);
    const [, , sent, config, lines] = answerRow;
    return { prompt: true, sent, config, lines };
  }
  const row = TABLE.find(
    ([command, flag, saved, stdin]) =>
      command === cell.command && flag === cell.flag && saved === cell.saved && stdin === cell.stdin,
  );
  if (!row) throw new Error(`no row for ${cellKey(cell)}`);
  const [, , , , prompt, sent, config, lines] = row;
  // Every audit run reads the same package.json in the scratch directory.
  return {
    prompt,
    sent,
    config,
    lines: lines.map((line) => line.replace(MANIFEST, () => shellArg(manifestPath))),
  };
}

/**
 * Where check and audit answer differently for the same inputs: `audit`
 * asks on a terminal and prints how to share when it cannot ask, where
 * `check` never asks and prints nothing; and `check` counts every scan
 * toward the opt-in tip, where `audit` counts only a scan it shares.
 */
function commandsDiffer(flag: Flag, saved: Saved): boolean {
  return flag === "--no-contribute" || (flag === "none" && saved !== "true");
}

describe("contribution decision table", () => {
  it("dist/index.js exists and every cell has a row", () => {
    expect(existsSync(CLI_PATH)).toBe(true);
    expect(TABLE).toHaveLength(CELLS.length / CIS.length);
    expect(ANSWER_TABLE).toHaveLength(ANSWER_CELLS.length);
    for (const cell of ALL_CELLS) expect(() => expectedFor(cell)).not.toThrow();
  });

  it.each(ALL_CELLS.map((cell) => [cellKey(cell), cell] as const))("%s", (_key, cell) => {
    if (!existsSync(CLI_PATH)) return;
    expect(observed.get(cellKey(cell))).toEqual(expectedFor(cell));
  });

  it("an empty answer sends nothing and saves nothing", () => {
    if (!existsSync(CLI_PATH)) return;
    const cell: Cell = { command: "audit", flag: "none", saved: "absent", stdin: "terminal", ci: "no CI", reply: "" };
    const run = observed.get(cellKey(cell));
    expect(run?.prompt).toBe(true);
    expect(run?.sent).toEqual([]);
    expect(run?.config).toBeNull();
  });

  it("the answer once sends this run's scans and saves nothing", () => {
    if (!existsSync(CLI_PATH)) return;
    const cell: Cell = { command: "audit", flag: "none", saved: "absent", stdin: "terminal", ci: "no CI", reply: "once" };
    const run = observed.get(cellKey(cell));
    expect(run?.prompt).toBe(true);
    expect(run?.sent).toEqual(["contribute scan_result", "publish"]);
    expect(run?.config).toBeNull();
  });

  it("the lines printed before the question name the three tools a yes turns sharing on for", () => {
    if (!existsSync(CLI_PATH)) return;
    for (const cell of ANSWER_CELLS) {
      const lines = observed.get(cellKey(cell))?.lines ?? [];
      const before = lines.slice(0, lines.indexOf(QUESTION)).join("\n");
      expect(lines).toContain(QUESTION);
      expect(before).toContain(
        "turns sharing on for later scans by ai-trust, hackmyagent and opena2a-cli on this machine",
      );
    }
  });

  it("no command asks without a terminal, under a flag, or in check", () => {
    if (!existsSync(CLI_PATH)) return;
    for (const cell of CELLS) {
      if (cell.command === "audit" && cell.flag === "none" && cell.stdin === "terminal") continue;
      expect({ cell: cellKey(cell), prompt: observed.get(cellKey(cell))?.prompt }).toEqual({
        cell: cellKey(cell),
        prompt: false,
      });
    }
  });

  it("sends nothing outside the per-cell registry paths", () => {
    if (!existsSync(CLI_PATH)) return;
    expect(sentTo(undefined)).toEqual([]);
  });

  it("check and audit differ only where listed", () => {
    if (!existsSync(CLI_PATH)) return;
    for (const cell of CELLS.filter((c) => c.command === "check")) {
      const audit = observed.get(cellKey({ ...cell, command: "audit" }));
      const same = JSON.stringify(observed.get(cellKey(cell))) === JSON.stringify(audit);
      expect({ cell: cellKey(cell), differ: !same }).toEqual({
        cell: cellKey(cell),
        differ: commandsDiffer(cell.flag, cell.saved),
      });
    }
  });
});
