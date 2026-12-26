/**
 * `--no-registry`: `check` and `audit` ask the registry nothing, share
 * nothing with it and scan locally; `check --no-scan` and `batch`, which
 * only ask the registry, are usage errors with it.
 *
 * In the form of src/contribution-decision-table.test.ts: each cell runs the
 * built `dist/index.js` with its own HOME against one local server that
 * plays both registries, so nothing leaves the machine. The server is the
 * npm registry `npm pack` downloads the fixture package from, and the trust
 * registry, which has no data for any package. It records every request
 * that is not a download of the fixture: each one under `/api/`, by cell,
 * and any other path.
 *
 * Each `--no-registry` cell is run with `--registry-url` pointing at its own
 * path of that server, so a request it made would be recorded there. The
 * same commands without the flag are the controls: they record the lookup.
 *
 * The second half gives formatBatchResults the answers of an
 * `audit --no-registry` run and reads every line of the report that speaks
 * of the registry, branch by branch.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { BatchResponse, TrustAnswer } from "@opena2a/registry-client";
import { formatBatchResults } from "./output/formatter.js";
import { trustGate } from "./output/trust-gate.js";
import { BATCH_NO_REGISTRY_PROBLEM } from "./commands/batch.js";
import { CHECK_NO_REGISTRY_NO_SCAN_PROBLEM, rerunCommand } from "./commands/check.js";
import {
  NO_REGISTRY_WINS_LINE,
  REGISTRY_NOT_ASKED,
  REGISTRY_NOT_ASKED_LINE,
} from "./utils/no-registry.js";

const CLI_PATH = resolve(__dirname, "../dist/index.js");
/** The package the local npm registry serves. */
const PACKAGE = "local-scan-fixture-pkg";
/** Names the local npm registry does not have: their download fails. */
const MISSING = "local-scan-missing-pkg";
const OTHER_MISSING = "local-scan-other-missing-pkg";
/** A name on the known-library list, which the local npm registry does not have either. */
const LIBRARY = "express";
const SEEDED_AT = "2026-01-01T00:00:00.000Z";
const SAVED_YES = `{"contribute":{"enabled":true,"decidedAt":"${SEEDED_AT}"}}\n`;

interface Cell {
  /** The arguments after `dist/index.js`, without `--registry-url`. */
  args: (paths: Paths) => string[];
  /** The config file the cell starts with, when it has one. */
  saved?: string;
  /** stdin says it is a terminal. */
  terminal?: boolean;
  /** The directory the command runs in holds a package.json, a file `audit` reads. */
  inProject?: boolean;
}

interface Paths {
  manifest: string;
  mixedManifest: string;
  missingManifest: string;
  libraryManifest: string;
  scanDir: string;
}

interface Observed {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Requests under `/api/` on the cell's registry path, in order. */
  registry: string[];
  /** The config file's saved contribution choice after the run. */
  savedChoice: unknown;
}

const CELLS = {
  // check <fixture>: the flag, and the control without it.
  checkNoRegistry: { args: () => ["check", PACKAGE, "--no-deep", "--no-registry"] },
  checkNoRegistryJson: { args: () => ["check", PACKAGE, "--no-deep", "--no-registry", "--json"] },
  checkControl: { args: () => ["check", PACKAGE, "--no-deep", "--json"] },
  // audit <manifest>: the flag, and the control without it.
  auditNoRegistry: { args: (p) => ["audit", p.manifest, "--no-deep", "--no-registry"] },
  auditNoRegistryJson: { args: (p) => ["audit", p.manifest, "--no-deep", "--no-registry", "--json"] },
  auditControl: {
    args: (p) => ["audit", p.manifest, "--no-deep", "--scan-missing", "--no-contribute", "--json"],
  },
  // On a terminal `audit` asks whether to scan and whether to share: with the flag it asks neither.
  auditNoRegistryTerminal: {
    args: (p) => ["audit", p.manifest, "--no-deep", "--no-registry"],
    terminal: true,
  },
  // Usage errors.
  checkNoScan: { args: () => ["check", PACKAGE, "--no-registry", "--no-scan"] },
  checkNoScanJson: { args: () => ["check", PACKAGE, "--no-registry", "--no-scan", "--json"] },
  batch: { args: () => ["batch", "x", "--no-registry"] },
  batchJson: { args: () => ["batch", "x", "--no-registry", "--json"] },
  batchControl: { args: () => ["batch", "x", "--json"] },
  // --contribute and a saved yes: --no-registry wins.
  checkContribute: {
    args: () => ["check", PACKAGE, "--no-deep", "--no-registry", "--contribute", "--json"],
    saved: SAVED_YES,
  },
  checkSavedYes: {
    args: () => ["check", PACKAGE, "--no-deep", "--no-registry", "--json"],
    saved: SAVED_YES,
  },
  checkSavedYesControl: {
    args: () => ["check", PACKAGE, "--no-deep", "--json"],
    saved: SAVED_YES,
  },
  auditContribute: {
    args: (p) => ["audit", p.manifest, "--no-deep", "--no-registry", "--contribute", "--json"],
    saved: SAVED_YES,
  },
  // A skill: target reads a narrative from the registry before it scans.
  skillNoRegistry: { args: () => ["check", `skill:${PACKAGE}`, "--no-deep", "--no-registry", "--json"] },
  // --scan-path asks the registry nothing with or without the flag.
  scanPathNoRegistry: {
    args: (p) => ["check", "label", "--scan-path", p.scanDir, "--no-deep", "--no-registry", "--no-scan", "--json"],
  },
  // In a directory with a package.json, check's output ends with the audit of it.
  checkInProject: { args: () => ["check", PACKAGE, "--no-deep", "--no-registry"], inProject: true },
  checkInProjectControl: { args: () => ["check", PACKAGE, "--no-deep"], inProject: true },
  // A package the npm registry does not have.
  checkMissing: { args: () => ["check", MISSING, "--no-deep", "--no-registry"], inProject: true },
  checkMissingJson: { args: () => ["check", MISSING, "--no-deep", "--no-registry", "--json"] },
  // audit reports where not every scan succeeds.
  auditMixed: { args: (p) => ["audit", p.mixedManifest, "--no-deep", "--no-registry"] },
  auditMixedJson: { args: (p) => ["audit", p.mixedManifest, "--no-deep", "--no-registry", "--json"] },
  auditNoneScanned: { args: (p) => ["audit", p.missingManifest, "--no-deep", "--no-registry"] },
  auditNoneScannedLibrary: { args: (p) => ["audit", p.libraryManifest, "--no-deep", "--no-registry"] },
} satisfies Record<string, Cell>;

type CellName = keyof typeof CELLS;
const CELL_NAMES = Object.keys(CELLS) as CellName[];

let scratch: string;
let server: Server;
let baseUrl: string;
let tarballName: string;
let tarball: Buffer;
let paths: Paths;
let ttyPreload: string;
/** Requests under `/api/`, by cell prefix. */
const registryRequests = new Map<string, string[]>();
/** Requests on a path that is neither a cell's nor the fixture's. */
const otherRequests: string[] = [];
const observed = new Map<CellName, Observed>();
/** The control for the narrative read of a `skill:` target, run alone. */
let skillControl: Observed;
let skillControlRequests: string[];
/** `ai-trust --help`. */
let rootHelp: string;

function startServer(): Promise<Server> {
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    // npm registry: the fixture's packument and tarball.
    if (req.method === "GET" && url.pathname === `/${PACKAGE}`) {
      return send(200, {
        name: PACKAGE,
        "dist-tags": { latest: "1.0.0" },
        versions: {
          "1.0.0": {
            name: PACKAGE,
            version: "1.0.0",
            dist: {
              tarball: `${baseUrl}/${PACKAGE}/-/${tarballName}`,
              integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
            },
          },
        },
      });
    }
    if (req.method === "GET" && url.pathname === `/${PACKAGE}/-/${tarballName}`) {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      return res.end(tarball);
    }
    // Trust registry, one path prefix per cell: /<cell>/api/v1/...
    const match = /^\/(c\d+)(\/api\/.*)$/.exec(url.pathname);
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (match) {
        const [, prefix, path] = match;
        registryRequests.set(prefix, [...(registryRequests.get(prefix) ?? []), `${req.method} ${path}`]);
        if (req.method === "POST" && path === "/api/v1/trust/batch") {
          // No data for any of the names asked about.
          const asked = (JSON.parse(body) as { packages?: { name: string }[] }).packages ?? [];
          const results = asked.map(({ name }) => ({ name, packageId: null }));
          return send(200, { results, total: results.length });
        }
        return send(404, { error: "package not found" });
      }
      // Anything else: a name the npm registry does not have, or a request
      // sent to the server's root, such as the narrative read.
      otherRequests.push(`${req.method} ${url.pathname}`);
      return send(404, { error: "not found" });
    });
  });
  return new Promise((resolveServer) => srv.listen(0, "127.0.0.1", () => resolveServer(srv)));
}

function cellEnv(home: string): NodeJS.ProcessEnv {
  // An allow-list: no host config, no consent file, no usage telemetry; npm
  // reads the local registry and keeps its cache in the cell's directory.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    NO_COLOR: "1",
    OPENA2A_TELEMETRY: "off",
    npm_config_registry: baseUrl,
    npm_config_cache: join(home, ".npm"),
    npm_config_update_notifier: "false",
    npm_config_fetch_retries: "0",
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

function run(cell: Cell, prefix: string): Promise<Observed> {
  const home = join(scratch, "cells", prefix);
  mkdirSync(join(home, ".opena2a"), { recursive: true });
  const configPath = join(home, ".opena2a", "config.json");
  if (cell.saved !== undefined) writeFileSync(configPath, cell.saved);
  if (cell.inProject) {
    writeFileSync(join(home, "package.json"), JSON.stringify({ name: "project", version: "1.0.0" }));
  }
  const nodeArgs = cell.terminal ? ["--require", ttyPreload] : [];

  return new Promise((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      [...nodeArgs, CLI_PATH, ...cell.args(paths), "--registry-url", `${baseUrl}/${prefix}`],
      { cwd: home, env: cellEnv(home), stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      let savedChoice: unknown;
      if (existsSync(configPath)) {
        try {
          savedChoice = (JSON.parse(readFileSync(configPath, "utf-8")) as { contribute?: { enabled?: unknown } })
            .contribute?.enabled;
        } catch {
          savedChoice = "(not JSON)";
        }
      }
      resolveRun({
        status,
        stdout,
        stderr,
        registry: [...(registryRequests.get(prefix) ?? [])],
        savedChoice,
      });
    });
    // The answer to a question; read only when a question asks for it.
    child.stdin.end("y\n");
  });
}

async function runAll(concurrency: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < CELL_NAMES.length) {
      const index = next++;
      const name = CELL_NAMES[index];
      observed.set(name, await run(CELLS[name], `c${index}`));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}

function writeManifest(dir: string, names: string[]): string {
  mkdirSync(dir);
  const file = join(dir, "package.json");
  writeFileSync(
    file,
    JSON.stringify({
      name: "project",
      version: "1.0.0",
      dependencies: Object.fromEntries(names.map((name) => [name, "1.0.0"])),
    }),
  );
  return file;
}

beforeAll(async () => {
  if (!existsSync(CLI_PATH)) return;
  scratch = mkdtempSync(join(tmpdir(), "ai-trust-no-registry-"));
  server = await startServer();
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The package the local npm registry serves, packed from two files.
  const source = join(scratch, "source");
  mkdirSync(source);
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: PACKAGE, version: "1.0.0" }));
  writeFileSync(join(source, "index.js"), "module.exports = 1;\n");
  execFileSync("npm", ["pack", "--pack-destination", scratch], {
    cwd: source,
    env: cellEnv(join(scratch, "pack-home")),
    stdio: "pipe",
  });
  tarballName = readdirSync(scratch).find((f) => f.endsWith(".tgz")) ?? "";
  tarball = readFileSync(join(scratch, tarballName));

  paths = {
    manifest: writeManifest(join(scratch, "project"), [PACKAGE]),
    mixedManifest: writeManifest(join(scratch, "mixed"), [PACKAGE, LIBRARY, MISSING]),
    missingManifest: writeManifest(join(scratch, "missing"), [MISSING, OTHER_MISSING]),
    libraryManifest: writeManifest(join(scratch, "library"), [LIBRARY, MISSING]),
    scanDir: source,
  };

  ttyPreload = join(scratch, "stdin-terminal.cjs");
  writeFileSync(ttyPreload, "process.stdin.isTTY = true;\n");

  rootHelp = execFileSync(process.execPath, [CLI_PATH, "--help"], {
    env: cellEnv(join(scratch, "help-home")),
    encoding: "utf-8",
  });

  await runAll(6);

  // The narrative read goes to the root of the registry URL's host, not to
  // the cell's path, so its control runs alone, after every other cell: the
  // requests it adds to `otherRequests` are its own.
  const before = otherRequests.length;
  skillControl = await run(
    { args: () => ["check", `skill:${PACKAGE}`, "--no-deep", "--json"] },
    `c${CELL_NAMES.length}`,
  );
  skillControlRequests = otherRequests.slice(before);
}, 900000);

afterAll(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

function cell(name: CellName): Observed {
  const o = observed.get(name);
  if (!o) throw new Error(`cell ${name} did not run`);
  return o;
}

function stderrLines(o: Observed): string[] {
  return o.stderr.split("\n").filter((l) => l.trim() !== "");
}

/** The lines of a report that speak of the registry. */
function registryLines(text: string): string[] {
  return text.split("\n").filter((l) => /registr|NO DATA/i.test(l));
}

const built = existsSync(CLI_PATH);

describe("the built CLI", () => {
  it("dist/index.js exists, so the runs below are not skipped", () => {
    expect(built).toBe(true);
  });
});

describe.runIf(built)("--no-registry is listed", () => {
  it("in the root help, beside --registry-url, with the text of what it does", () => {
    const lines = rootHelp.split("\n");
    const at = lines.findIndex((l) => /^\s+--no-registry\s/.test(l));
    expect(at).toBeGreaterThan(-1);
    expect(lines[at - 1]).toMatch(/--registry-url <url>|api\.oa2a\.org/);
    expect(rootHelp.replace(/\s+/g, " ")).toContain(
      "--no-registry ask the OpenA2A Registry nothing and share nothing with it on this run",
    );
  });
});

describe("--no-registry is listed in the docs", () => {
  const root = resolve(__dirname, "..");
  const reference = readFileSync(join(root, "docs/commands.md"), "utf-8");

  it("docs/commands.md lists it among the flags of check and says what it does", () => {
    const flags = reference.split("\n").find((l) => l.startsWith("Flags: `--type`") && l.includes("`--no-scan`"));
    expect(flags).toContain("`--no-registry`");
    expect(reference).toContain(
      "`--no-registry` is a global option: ask the OpenA2A Registry nothing and share nothing with it on this run.",
    );
    expect(reference).toContain("ai-trust check mcp-server-xyz --no-registry");
    expect(reference).toContain("ai-trust audit package.json --no-registry");
    expect(reference).toContain("`batch <names...> --no-registry` is a usage error, exit 1.");
  });

  it("the docs and the changelog say what is still sent, field by field", () => {
    const section = reference.split("## Running without the registry")[1].split("\n## ")[0];
    expect(section).toContain("which receives the package name and the version asked for");
    expect(section).toContain(
      "the tool name and version, the command name, success, duration, platform, Node.js major version and install ID",
    );
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf-8");
    const unreleased = changelog.split("\n## ")[1];
    expect(unreleased).toContain("**`--no-registry` runs `check` and `audit` without a request to the registry.**");
    for (const text of [section, unreleased.split("\n").find((l) => l.includes("**`--no-registry` runs"))!]) {
      expect(text).not.toMatch(/anonymous|anonymized|prevents|guarantees|compliant/i);
    }
  });
});

describe.runIf(built)("check <fixture> --no-registry", () => {
  it("records no request to the registry and ends as a local scan ends", () => {
    const text = cell("checkNoRegistry");
    expect(text.registry).toEqual([]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(PACKAGE);
    expect(text.stdout).toContain("downloaded package");
    expect(text.stdout).toMatch(/Security\s+\S* ?100\/100/);

    const json = cell("checkNoRegistryJson");
    expect(json.registry).toEqual([]);
    expect(json.status).toBe(0);
    const result = JSON.parse(json.stdout);
    expect(result).toMatchObject({ name: PACKAGE, source: "scan", found: true, verdict: "safe" });
  });

  it("prints one line on stderr that says the registry was not asked", () => {
    for (const name of ["checkNoRegistry", "checkNoRegistryJson"] as const) {
      expect(stderrLines(cell(name)).filter((l) => l.includes("--no-registry"))).toEqual([
        REGISTRY_NOT_ASKED_LINE,
      ]);
    }
    expect(REGISTRY_NOT_ASKED_LINE).toBe("Registry not asked (--no-registry).");
  });

  it("carries no registry score, and no failed lookup", () => {
    const result = JSON.parse(cell("checkNoRegistryJson").stdout);
    expect(result).not.toHaveProperty("registry");
    expect(result).not.toHaveProperty("registryError");
    expect(cell("checkNoRegistry").stdout).not.toMatch(/Registry \d+\/100/);
    expect(cell("checkNoRegistry").stderr).not.toContain("Registry lookup failed");
  });

  it("the control without the flag records the lookup", () => {
    const control = cell("checkControl");
    expect(control.registry).toEqual(["GET /api/v1/trust/query"]);
    expect(control.status).toBe(0);
    expect(control.stderr).not.toContain("--no-registry");
    // The same scan result, flag or no flag.
    expect(JSON.parse(control.stdout)).toEqual(JSON.parse(cell("checkNoRegistryJson").stdout));
  });

  it("the command that reruns the scan keeps the flag, and leaves out what to send and where", () => {
    const opts = { deep: false, contribute: true, type: "mcp_server" };
    const registryUrl = "http://127.0.0.1:8080";
    expect(rerunCommand(PACKAGE, opts, registryUrl, true)).toBe(
      `ai-trust check ${PACKAGE} --type mcp_server --no-deep --no-registry`,
    );
    expect(rerunCommand(PACKAGE, opts, registryUrl, false)).toBe(
      `ai-trust check ${PACKAGE} --type mcp_server --no-deep --contribute --registry-url ${registryUrl}`,
    );
  });

  it("the audit step its output ends with carries the flag, so running it asks the registry nothing either", () => {
    const inProject = cell("checkInProject");
    expect(inProject.registry).toEqual([]);
    expect(inProject.stdout).toContain("  Full project audit: ai-trust audit package.json --no-registry\n");
    expect(commands(inProject.stdout).filter((c) => !c.endsWith(" --no-registry"))).toEqual([]);
    // Without the flag the step is the plain audit.
    expect(cell("checkInProjectControl").stdout).toContain(
      "  Full project audit: ai-trust audit package.json\n",
    );
  });

  it("a package its index does not have ends as that scan ends, exit 2, with nothing asked", () => {
    const missing = cell("checkMissing");
    expect(missing.registry).toEqual([]);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toContain(`Package not found: ${MISSING}`);
    expect(registryLines(missing.stdout)).toEqual([
      "  • Full project audit  ai-trust audit package.json --no-registry",
    ]);
    expect(stderrLines(missing)[0]).toBe(REGISTRY_NOT_ASKED_LINE);

    const json = cell("checkMissingJson");
    expect(json.registry).toEqual([]);
    expect(json.status).toBe(2);
    expect(JSON.parse(json.stdout)).toMatchObject({ name: MISSING, found: false });
    expect(json.stdout).not.toMatch(/OpenA2A Registry/);
  });

  it("reads no narrative for a skill: target, where the control reads one", () => {
    const skill = cell("skillNoRegistry");
    expect(skill.registry).toEqual([]);
    expect(skill.status).toBe(0);
    expect(JSON.parse(skill.stdout)).toMatchObject({ name: PACKAGE, source: "scan" });

    expect(skillControlRequests).toEqual(["GET /api/v1/trust/narrative"]);
    expect(skillControl.registry).toEqual(["GET /api/v1/trust/query"]);
  });

  it("with --scan-path the directory is scanned and nothing is asked, as without the flag", () => {
    const scan = cell("scanPathNoRegistry");
    expect(scan.registry).toEqual([]);
    expect(JSON.parse(scan.stdout)).toMatchObject({ name: "label", source: "scan" });
    expect(stderrLines(scan)).toContain(REGISTRY_NOT_ASKED_LINE);
  });
});

describe.runIf(built)("audit <manifest> --no-registry", () => {
  it("records no request to the registry and ends as a local scan ends", () => {
    const text = cell("auditNoRegistry");
    expect(text.registry).toEqual([]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain(`1 AI package audited · ${REGISTRY_NOT_ASKED}`);
    expect(text.stdout).toMatch(new RegExp(`${PACKAGE}\\s+-\\s+SAFE\\s+.*local\\s+today`));
    expect(stderrLines(text)).toEqual([
      REGISTRY_NOT_ASKED_LINE,
      "Scanning 1 package(s)...",
      `  Scanning ${PACKAGE}...`,
    ]);

    const json = cell("auditNoRegistryJson");
    expect(json.registry).toEqual([]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      results: [
        {
          name: PACKAGE,
          found: true,
          trustLevel: 3,
          trustScore: 1,
          verdict: "safe",
          scanStatus: "local",
          ecosystem: "npm",
        },
      ],
      meta: { total: 1, found: 1, notFound: 0 },
      registryAsked: false,
    });
  });

  it("the control without the flag records the batch", () => {
    const control = cell("auditControl");
    expect(control.registry).toEqual(["POST /api/v1/trust/batch"]);
    expect(control.status).toBe(0);
    expect(control.stderr).not.toContain("--no-registry");
    expect(JSON.parse(control.stdout)).not.toHaveProperty("registryAsked");
  });

  it("asks no question on a terminal, neither whether to scan nor whether to share", () => {
    const terminal = cell("auditNoRegistryTerminal");
    expect(terminal.registry).toEqual([]);
    expect(terminal.status).toBe(0);
    expect(terminal.stderr).not.toMatch(/\[Y\/n\]/);
    expect(terminal.stderr).toBe(cell("auditNoRegistry").stderr);
    expect(terminal.savedChoice).toBeUndefined();
  });

  it("says Registry not asked for the dependencies it could not scan, beside the one it scanned", () => {
    const mixed = cell("auditMixed");
    expect(mixed.registry).toEqual([]);
    expect(mixed.status).toBe(2);
    expect(registryLines(mixed.stdout)).toEqual([
      `  1 AI package audited · 1 library out of scope · 1 unclassified · ${REGISTRY_NOT_ASKED}`,
      `  Audit failed: 2 dependencies were not scanned (${REGISTRY_NOT_ASKED}): ${LIBRARY}, ${MISSING}`,
      `  Next: ai-trust check ${LIBRARY} --no-registry`,
      `  Not scanned (${REGISTRY_NOT_ASKED}): ${LIBRARY}`,
      `  ${REGISTRY_NOT_ASKED}, not scanned and not on the known-library list. Classify them:`,
      `  Classify unknown:  ai-trust check ${MISSING} --no-registry`,
    ]);
    expect(mixed.stdout).not.toContain("--scan-missing");

    const json = cell("auditMixedJson");
    expect(json.registry).toEqual([]);
    expect(json.status).toBe(2);
    const parsed = JSON.parse(json.stdout);
    expect(parsed.meta).toEqual({ total: 3, found: 1, notFound: 2 });
    expect(parsed.registryAsked).toBe(false);
    expect(parsed.results.slice(1)).toEqual([
      { name: LIBRARY, found: false, ecosystem: "npm" },
      { name: MISSING, found: false, ecosystem: "npm" },
    ]);
  });

  it("says Registry not asked when every dependency is unclassified and none could be scanned", () => {
    const none = cell("auditNoneScanned");
    expect(none.registry).toEqual([]);
    expect(none.status).toBe(2);
    expect(registryLines(none.stdout)).toEqual([
      `  0 AI packages audited · 2 unclassified · ${REGISTRY_NOT_ASKED}`,
      `  Audit failed: 2 dependencies were not scanned (${REGISTRY_NOT_ASKED}): ${MISSING}, ${OTHER_MISSING}`,
      `  Next: ai-trust check ${MISSING} --no-registry`,
      `  ${REGISTRY_NOT_ASKED}. These packages were not scanned and aren't on the known-library allowlist.`,
      `  Classify individually: ai-trust check ${MISSING} --no-registry`,
      `                         ai-trust check ${OTHER_MISSING} --no-registry`,
    ]);
    expect(none.stdout).not.toMatch(/registered|in registry|in the registry/);
    expect(none.stderr).toContain(`Could not scan ${MISSING}`);
  });

  it("says Registry not asked when none could be scanned and one is a library by name", () => {
    const library = cell("auditNoneScannedLibrary");
    expect(library.registry).toEqual([]);
    expect(library.status).toBe(2);
    expect(registryLines(library.stdout)).toEqual([
      `  No AI packages found by name in 2 dependencies · ${REGISTRY_NOT_ASKED}`,
      `  Audit failed: 2 dependencies were not scanned (${REGISTRY_NOT_ASKED}): ${LIBRARY}, ${MISSING}`,
      `  Next: ai-trust check ${LIBRARY} --no-registry`,
      `  Not scanned (${REGISTRY_NOT_ASKED}): ${LIBRARY}`,
      `  ${REGISTRY_NOT_ASKED}, not scanned and not on the known-library list. Classify them:`,
      `  Check an AI package:    ai-trust check ${MISSING} --no-registry`,
    ]);
    expect(library.stdout).not.toMatch(/registered|in registry|in the registry/);
  });
});

describe.runIf(built)("usage errors with --no-registry", () => {
  it("check <fixture> --no-registry --no-scan exits 1 with the usage message and records no request", () => {
    const text = cell("checkNoScan");
    expect(text.status).toBe(1);
    expect(text.stderr).toBe(`Error: ${CHECK_NO_REGISTRY_NO_SCAN_PROBLEM}\n`);
    expect(text.stdout).toBe("");
    expect(text.registry).toEqual([]);

    const json = cell("checkNoScanJson");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({ error: CHECK_NO_REGISTRY_NO_SCAN_PROBLEM });
    expect(json.stderr).toBe("");
    expect(json.registry).toEqual([]);
  });

  it("batch x --no-registry exits 1 with the usage message and records no request", () => {
    const text = cell("batch");
    expect(text.status).toBe(1);
    expect(text.stderr).toBe(`Error: ${BATCH_NO_REGISTRY_PROBLEM}\n`);
    expect(text.stdout).toBe("");
    expect(text.registry).toEqual([]);

    const json = cell("batchJson");
    expect(json.status).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({ error: BATCH_NO_REGISTRY_PROBLEM });
    expect(json.registry).toEqual([]);

    expect(cell("batchControl").registry).toEqual(["POST /api/v1/trust/batch"]);
  });
});

describe.runIf(built)("nothing is shared on a --no-registry run", () => {
  it("check <fixture> --no-registry --contribute with a saved yes records no request and says the flag wins", () => {
    const run = cell("checkContribute");
    expect(run.registry).toEqual([]);
    expect(run.status).toBe(0);
    expect(stderrLines(run).filter((l) => /--no-registry|--contribute/.test(l))).toEqual([
      REGISTRY_NOT_ASKED_LINE,
      NO_REGISTRY_WINS_LINE,
    ]);
    expect(NO_REGISTRY_WINS_LINE).toContain("--no-registry wins");
    // The saved choice is left as it was.
    expect(run.savedChoice).toBe(true);
  });

  it("a saved yes alone shares nothing with the flag, and shares the scan without it", () => {
    const saved = cell("checkSavedYes");
    expect(saved.registry).toEqual([]);
    expect(saved.stderr).not.toContain("wins");
    expect(saved.savedChoice).toBe(true);

    expect([...cell("checkSavedYesControl").registry].sort()).toEqual([
      "GET /api/v1/trust/query",
      "POST /api/v1/contribute",
      "POST /api/v1/contribute",
      "POST /api/v1/trust/publish",
    ]);
  });

  it("audit <manifest> --no-registry --contribute with a saved yes records no request and says the flag wins", () => {
    const run = cell("auditContribute");
    expect(run.registry).toEqual([]);
    expect(run.status).toBe(0);
    expect(stderrLines(run).filter((l) => /--no-registry|--contribute/.test(l))).toEqual([
      REGISTRY_NOT_ASKED_LINE,
      NO_REGISTRY_WINS_LINE,
    ]);
    expect(run.savedChoice).toBe(true);
  });
});

describe.runIf(built)("the whole run", () => {
  it("no --no-registry cell sent anything under /api/, on its own path or any other", () => {
    for (const name of CELL_NAMES) {
      if (!CELLS[name].args(paths).includes("--no-registry")) continue;
      expect({ name, registry: cell(name).registry }).toEqual({ name, registry: [] });
    }
    // Outside the cells' paths: the downloads of names the npm registry does
    // not have, and the control's narrative read.
    const allowed = new Set([`/${LIBRARY}`, `/${MISSING}`, `/${OTHER_MISSING}`, "/api/v1/trust/narrative"]);
    expect(otherRequests.filter((r) => !allowed.has(r.replace(/^GET /, "")))).toEqual([]);
    expect(otherRequests.filter((r) => r.includes("/api/"))).toEqual(skillControlRequests);
  });
});

// ── The audit report, branch by branch ───────────────────────────────────

/** A dependency of an `audit --no-registry` run that was not scanned. */
function notScanned(name: string): TrustAnswer {
  return { name, found: false, trustLevel: 0, trustScore: 0, verdict: "unknown" };
}

/** A dependency of an `audit --no-registry` run after its local scan. */
function scanned(name: string, trustLevel = 3): TrustAnswer {
  return { name, found: true, trustLevel, trustScore: 0.9, verdict: "safe", scanStatus: "local" };
}

function response(results: TrustAnswer[]): BatchResponse {
  const found = results.filter((r) => r.found).length;
  return { results, meta: { total: results.length, found, notFound: results.length - found } };
}

function report(results: TrustAnswer[], registryNotAsked: boolean, file = "package.json"): string {
  return formatBatchResults(response(results), 2, {
    file,
    scannedMissing: true,
    ecosystem: "npm",
    registryNotAsked,
  }).replace(/\x1b\[[0-9;]*m/g, "");
}

/** What a report must not say on a run that did not ask the registry. */
const REGISTRY_CLAIM = /not found in registry|not in registry|not in the registry|registered as|NO DATA/i;

/** Every `ai-trust` command a report prints. */
function commands(text: string): string[] {
  return text.match(/ai-trust (?:check|audit|batch) .*/g) ?? [];
}

describe("the audit report of a --no-registry run", () => {
  const BRANCHES: [string, TrustAnswer[]][] = [
    ["every dependency scanned", [scanned("a-pkg"), scanned("b-pkg")]],
    ["one scanned below the minimum level", [scanned("a-pkg"), scanned("b-pkg", 1)]],
    ["one scanned, one unclassified not scanned", [scanned("a-pkg"), notScanned("b-pkg")]],
    ["one scanned, one library not scanned", [scanned("a-pkg"), notScanned("express")]],
    [
      "one scanned, one unclassified and one library not scanned",
      [scanned("a-pkg"), notScanned("b-pkg"), notScanned("express")],
    ],
    ["none scanned, all unclassified", [notScanned("a-pkg"), notScanned("b-pkg")]],
    ["none scanned, all libraries", [notScanned("express"), notScanned("chalk")]],
    ["none scanned, a library and an unclassified", [notScanned("express"), notScanned("b-pkg")]],
    [
      "a row of the table that was not scanned",
      [scanned("a-pkg"), { ...notScanned("b-pkg"), packageType: "mcp_server" }],
    ],
    [
      "none scanned, one of an AI type",
      [{ ...notScanned("b-pkg"), packageType: "mcp_server" }, notScanned("express")],
    ],
  ];

  it.each(BRANCHES)("%s: no line says what the registry has", (_name, results) => {
    const text = report(results, true);
    expect(text.split("\n").filter((l) => REGISTRY_CLAIM.test(l))).toEqual([]);
    // The header says once that the registry was not asked.
    expect(text.split("\n")[1]).toMatch(new RegExp(` · ${REGISTRY_NOT_ASKED}$`));
  });

  it.each(BRANCHES)("%s: every ai-trust command carries --no-registry", (_name, results) => {
    const printed = commands(report(results, true));
    expect(printed.filter((c) => !c.endsWith(" --no-registry"))).toEqual([]);
    expect(printed.filter((c) => c.includes("--scan-missing"))).toEqual([]);
  });

  it.each(BRANCHES)("%s: the report without the flag says none of it", (_name, results) => {
    const text = report(results, false);
    expect(text).not.toContain(REGISTRY_NOT_ASKED);
    expect(text).not.toContain("--no-registry");
  });

  it.each(BRANCHES.filter(([, results]) => results.some((r) => !r.found)))(
    "%s: each dependency not scanned is named beside Registry not asked",
    (_name, results) => {
      const text = report(results, true);
      const missing = results.filter((r) => !r.found).map((r) => r.name);
      const one = missing.length === 1;
      expect(text).toContain(
        `  Audit failed: ${missing.length} ${one ? "dependency was" : "dependencies were"} not scanned (${REGISTRY_NOT_ASKED}): ${missing.join(", ")}`,
      );
      expect(trustGate(results, 2).passed).toBe(false);
    },
  );

  it("none scanned, all unclassified: the section says Registry not asked, not how they are registered", () => {
    const lines = report([notScanned("a-pkg"), notScanned("b-pkg")], true).split("\n");
    expect(lines).toContain(
      `  ${REGISTRY_NOT_ASKED}. These packages were not scanned and aren't on the known-library allowlist.`,
    );
    expect(lines).toContain("  Classify individually: ai-trust check a-pkg --no-registry");
    expect(lines).toContain("                         ai-trust check b-pkg --no-registry");
    // Without the flag the same answers read as the registry's.
    expect(report([notScanned("a-pkg"), notScanned("b-pkg")], false)).toContain(
      "  These packages aren't registered as AI and aren't on the known-library allowlist.",
    );
  });

  it("none scanned, with a library: the header, the library line and the Unclassified section", () => {
    const lines = report([notScanned("express"), notScanned("b-pkg")], true).split("\n");
    expect(lines).toContain(`  No AI packages found by name in 2 dependencies · ${REGISTRY_NOT_ASKED}`);
    expect(lines).toContain(`  Not scanned (${REGISTRY_NOT_ASKED}): express`);
    expect(lines).toContain(
      `  ${REGISTRY_NOT_ASKED}, not scanned and not on the known-library list. Classify them:`,
    );
    expect(lines).toContain("  Check an AI package:    ai-trust check b-pkg --no-registry");
    const without = report([notScanned("express"), notScanned("b-pkg")], false);
    expect(without).toContain("  No AI packages found in 2 dependencies\n");
    expect(without).toContain("  Not found in registry: express");
    expect(without).toContain("  Not in registry and not on the known-library list. Classify them:");
  });

  it("some scanned: the library line, the Unclassified section and the next steps", () => {
    const lines = report([scanned("a-pkg"), notScanned("b-pkg"), notScanned("express")], true).split("\n");
    expect(lines).toContain(
      `  1 AI package audited · 1 library out of scope · 1 unclassified · ${REGISTRY_NOT_ASKED}`,
    );
    expect(lines).toContain(`  Not scanned (${REGISTRY_NOT_ASKED}): express`);
    expect(lines).toContain(
      `  ${REGISTRY_NOT_ASKED}, not scanned and not on the known-library list. Classify them:`,
    );
    expect(lines).toContain("  Next: ai-trust check b-pkg --no-registry");
    expect(lines).toContain("  Classify unknown:  ai-trust check b-pkg --no-registry");
  });

  it("a scanned dependency below the minimum level: its check command carries the flag", () => {
    const lines = report([scanned("a-pkg"), scanned("b-pkg", 1)], true).split("\n");
    expect(lines).toContain("  Audit failed: 1 dependency is below minimum trust level 2: b-pkg");
    expect(lines).toContain("  Next: ai-trust check b-pkg --no-registry");
    expect(lines).toContain("  Inspect flagged:   ai-trust check b-pkg --no-registry");
  });

  it("a table row that was not scanned reads Registry not asked where it would read NO DATA", () => {
    const answers = [scanned("a-pkg"), { ...notScanned("b-pkg"), packageType: "mcp_server" }];
    const withFlag = report(answers, true).split("\n");
    const row = withFlag.find((l) => l.startsWith("  b-pkg "));
    expect(row).toMatch(new RegExp(`^  b-pkg\\s+-\\s+${REGISTRY_NOT_ASKED}\\s+-\\s+-\\s+-\\s*$`));
    expect(withFlag).toContain(`  1 package(s) not scanned (${REGISTRY_NOT_ASKED}):`);
    expect(withFlag).toContain("  Check individual:  ai-trust check b-pkg --no-registry");

    const without = report(answers, false).split("\n");
    expect(without.find((l) => l.startsWith("  b-pkg "))).toMatch(/^  b-pkg\s+-\s+NO DATA\s+-/);
    expect(without).toContain("  1 package(s) not found in registry:");
    // The columns after the two cells line up with the other rows, flag or no flag.
    const scanColumn = (ls: string[]) =>
      ls.filter((l) => /^  [ab]-pkg /.test(l)).map((l) => l.length >= 0 && l.indexOf("local"));
    expect(row!.trimEnd().length).toBe(without.find((l) => l.startsWith("  b-pkg "))!.trimEnd().length);
    expect(scanColumn(withFlag)[0]).toBe(scanColumn(without)[0]);
  });

  it("a PyPI dependency keeps its pip: prefix before the flag", () => {
    const text = formatBatchResults(response([notScanned("a-pkg")]), 2, {
      file: "requirements.txt",
      scannedMissing: true,
      ecosystem: "pypi",
      registryNotAsked: true,
    }).replace(/\x1b\[[0-9;]*m/g, "");
    expect(commands(text)).toEqual([
      "ai-trust check pip:a-pkg --no-registry",
      "ai-trust check pip:a-pkg --no-registry",
    ]);
  });
});
