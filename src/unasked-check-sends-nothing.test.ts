/**
 * What a `check` sends when nobody asked it to share, counted at a stand-in.
 *
 * ai-trust 0.7.6 sent a scan ping after every scan: the scanned package's
 * name, verdict and score, with no flag and no saved choice. It also sent a
 * usage event whatever DO_NOT_TRACK said. Since 0.8.0 a scan is sent only
 * when it is shared, and DO_NOT_TRACK keeps usage telemetry off.
 *
 * Each cell runs the built `dist/index.js` with a home of its own, which
 * holds no saved choice, against one local server on 127.0.0.1 that plays
 * the npm registry, the trust registry and the usage endpoint and keeps
 * every request (scripts/lib/contribution-harness.ts). The trust registry
 * has no data for the package, so each run scans it. Usage telemetry is on in
 * every cell, so a cell with no usage event is one DO_NOT_TRACK kept off.
 * The requests are counted at the server, not read from what the run prints,
 * and no run is given another host.
 *
 * Two cells are the controls: the run with no DO_NOT_TRACK sends one usage
 * event, and the run with `--contribute` sends the scan ping, so a cell that
 * records neither is not a server that records nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  USAGE_EVENT_PATH,
  packedPackage,
  runEnv,
  startLocalRegistry,
  type LocalRegistry,
  type RecordedRequest,
} from "../scripts/lib/contribution-harness.js";

const CLI_PATH = resolve(__dirname, "../dist/index.js");
const PACKAGE = "unasked-check-fixture-pkg";
const LOOKUPS = ["GET /api/v1/trust/query", "POST /api/v1/trust/batch"];

interface Cell {
  /** `--contribute`, or no flag. */
  flag: boolean;
  /** DO_NOT_TRACK=1, or the variable not set. */
  doNotTrack: boolean;
}

const CELLS = {
  unasked: { flag: false, doNotTrack: false },
  unaskedDoNotTrack: { flag: false, doNotTrack: true },
  sharedDoNotTrack: { flag: true, doNotTrack: true },
} satisfies Record<string, Cell>;
type CellName = keyof typeof CELLS;
const NAMES = Object.keys(CELLS) as CellName[];

let scratch = "";
let registry: LocalRegistry;
const exitCode = new Map<CellName, number | null>();

const cellId = (name: CellName) => `c${NAMES.indexOf(name)}`;
const requestsOf = (name: CellName) => registry.requests.filter((r) => r.cell === cellId(name));

/** What a request is: a lookup, a usage event, or each event of a contribution by its type. */
function kinds(r: RecordedRequest): string[] {
  const route = `${r.method} ${r.path}`;
  if (route !== "POST /api/v1/contribute") return [route];
  const events = (JSON.parse(r.body) as { events: { type: string }[] }).events;
  return events.map((event) => `contribute ${event.type}`);
}

/** Everything the cell's run sent that is not a lookup, sorted. */
const sent = (name: CellName) =>
  requestsOf(name)
    .flatMap(kinds)
    .filter((kind) => !LOOKUPS.includes(kind))
    .sort();

function runCell(name: CellName): Promise<void> {
  const cell: Cell = CELLS[name];
  const home = join(scratch, "homes", cellId(name));
  mkdirSync(home, { recursive: true });
  const registryUrl = `${registry.baseUrl}/${cellId(name)}`;
  const env: NodeJS.ProcessEnv = {
    ...runEnv(home, registry.baseUrl),
    OPENA2A_TELEMETRY: "on",
    OPENA2A_TELEMETRY_URL: `${registryUrl}${USAGE_EVENT_PATH}`,
  };
  if (cell.doNotTrack) env.DO_NOT_TRACK = "1";
  const flag = cell.flag ? ["--contribute"] : [];

  return new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [CLI_PATH, "check", PACKAGE, "--no-deep", ...flag, "--json", "--registry-url", registryUrl],
      { cwd: home, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      // The scan ran: stdout is the scan's JSON.
      if (!stdout.trim().startsWith("{")) {
        reject(new Error(`${name}: no JSON on stdout\n${stdout}\n${stderr}`));
        return;
      }
      exitCode.set(name, code);
      done();
    });
  });
}

beforeAll(async () => {
  if (!existsSync(CLI_PATH)) throw new Error("dist/index.js is missing: run npm run build");
  scratch = mkdtempSync(join(tmpdir(), "ai-trust-unasked-"));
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
    env: runEnv(join(scratch, "pack-home"), registry.baseUrl),
    stdio: "pipe",
  });
  registry.serve(packedPackage(source, packedTo));

  await Promise.all(NAMES.map(runCell));
}, 180000);

afterAll(async () => {
  await registry?.close();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe("a check with no saved choice and no flag", () => {
  it.each(NAMES)("%s: the run asked the stand-in about the package and scanned it", (name) => {
    expect(requestsOf(name).flatMap(kinds).filter((kind) => LOOKUPS.includes(kind)).length).toBeGreaterThan(0);
    expect(exitCode.get(name)).not.toBeNull();
  });

  it("sends no scan ping and no contribution: one usage event and nothing else", () => {
    expect(sent("unasked")).toEqual([`POST ${USAGE_EVENT_PATH}`]);
  });

  it("sends nothing at all with DO_NOT_TRACK=1: no scan ping, no contribution, no usage event", () => {
    expect(sent("unaskedDoNotTrack")).toEqual([]);
  });

  it("the stand-in counts a scan ping when one is sent: --contribute sends it, and still no usage event under DO_NOT_TRACK=1", () => {
    expect(sent("sharedDoNotTrack")).toEqual(["POST /api/v1/trust/publish", "contribute scan_ping", "contribute scan_result"]);
  });

  it("sends nothing to an address the stand-in does not know under a cell", () => {
    const known = [...LOOKUPS, "POST /api/v1/contribute", "POST /api/v1/trust/publish", `POST ${USAGE_EVENT_PATH}`];
    for (const name of NAMES) {
      expect(requestsOf(name).map((r) => `${r.method} ${r.path}`).filter((route) => !known.includes(route))).toEqual([]);
    }
  });
});
