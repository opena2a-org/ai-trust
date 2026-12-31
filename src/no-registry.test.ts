/**
 * What `check`, `audit` and `batch` send with `--no-registry`.
 *
 * Each cell runs the built `dist/index.js` with its own HOME against a local
 * server of its own that plays both the package index `npm pack` downloads
 * the package from and the trust registry, and records every request, so
 * nothing leaves the machine. A request under `/api/` is a request to the
 * trust registry; a request for the package or its tarball is a request to
 * the package index.
 *
 * Every `--no-registry` cell has a control beside it: the same run without
 * the flag, which records the lookup, so a cell that records nothing is not
 * a server that records nothing.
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

const CLI_PATH = resolve(__dirname, "../dist/index.js");
const PACKAGE = "no-registry-fixture-pkg";
/** A dependency the package index does not have, so its scan cannot run. */
const ABSENT = "no-registry-absent-pkg";

const NOT_ASKED = "Registry not asked (--no-registry).";
const NO_REGISTRY_WINS =
  "--contribute is ignored: --no-registry wins, and nothing is shared with the registry on this run.";
const SAVED_YES = '{"contribute":{"enabled":true,"decidedAt":"2026-01-01T00:00:00.000Z"}}\n';

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Requests under the trust registry's paths, as `METHOD path`, in order. */
  registry: string[];
  /** Requests to the package index, as `METHOD path`, in order. */
  index: string[];
}

interface CellSpec {
  /** The arguments after `dist/index.js`; `--registry-url` is added. */
  args: (paths: { manifest: string; mixedManifest: string }) => string[];
  /** The content of ~/.opena2a/config.json, when the cell seeds one. */
  config?: string;
}

const CELLS = {
  checkNoRegistry: { args: () => ["check", PACKAGE, "--no-deep", "--json", "--no-registry"] },
  checkControl: { args: () => ["check", PACKAGE, "--no-deep", "--json"] },
  checkNoRegistryText: { args: () => ["check", PACKAGE, "--no-deep", "--no-registry"] },
  auditNoRegistry: {
    args: ({ manifest }) => ["audit", manifest, "--no-deep", "--json", "--no-registry"],
  },
  auditControl: {
    args: ({ manifest }) => ["audit", manifest, "--scan-missing", "--no-deep", "--json"],
  },
  auditNoRegistryText: {
    args: ({ mixedManifest }) => ["audit", mixedManifest, "--no-deep", "--no-registry"],
  },
  auditControlText: {
    args: ({ mixedManifest }) => ["audit", mixedManifest, "--scan-missing", "--no-deep"],
  },
  checkNoRegistryNoScan: { args: () => ["check", PACKAGE, "--no-registry", "--no-scan"] },
  checkNoRegistryNoScanJson: {
    args: () => ["check", PACKAGE, "--no-registry", "--no-scan", "--json"],
  },
  batchNoRegistry: { args: () => ["batch", "x", "--no-registry"] },
  batchNoRegistryJson: { args: () => ["batch", "x", "--no-registry", "--json"] },
  batchControl: { args: () => ["batch", "x", "--json"] },
  checkNoRegistryContribute: {
    args: () => ["check", PACKAGE, "--no-deep", "--json", "--no-registry", "--contribute"],
    config: SAVED_YES,
  },
  checkContributeControl: {
    args: () => ["check", PACKAGE, "--no-deep", "--json", "--contribute"],
    config: SAVED_YES,
  },
  checkNoRegistrySavedYes: {
    args: () => ["check", PACKAGE, "--no-deep", "--json", "--no-registry"],
    config: SAVED_YES,
  },
  auditNoRegistryContribute: {
    args: ({ manifest }) => [
      "audit",
      manifest,
      "--no-deep",
      "--json",
      "--no-registry",
      "--contribute",
    ],
    config: SAVED_YES,
  },
  auditContributeControl: {
    args: ({ manifest }) => [
      "audit",
      manifest,
      "--scan-missing",
      "--no-deep",
      "--json",
      "--contribute",
    ],
    config: SAVED_YES,
  },
  checkMcpNoRegistry: {
    args: () => ["check", `mcp:${PACKAGE}`, "--no-deep", "--json", "--no-registry"],
  },
  checkMcpControl: { args: () => ["check", `mcp:${PACKAGE}`, "--no-deep", "--json"] },
  checkSkillNoRegistry: {
    args: () => ["check", `skill:${PACKAGE}`, "--no-deep", "--json", "--no-registry"],
  },
  // The flag before the command, as a global option may be written.
  checkFlagFirst: { args: () => ["--no-registry", "check", PACKAGE, "--no-deep", "--json"] },
  help: { args: () => ["--help"] },
} satisfies Record<string, CellSpec>;

type CellName = keyof typeof CELLS;

let scratch: string;
let tarballName: string;
let tarball: Buffer;
let manifest: string;
let mixedManifest: string;
const servers: Server[] = [];
const runs = new Map<CellName, Run>();

function cellEnv(home: string, indexUrl: string): NodeJS.ProcessEnv {
  // An allow-list: no host config, no usage telemetry; npm reads the local
  // package index and keeps its cache in the cell's directory.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    NO_COLOR: "1",
    OPENA2A_TELEMETRY: "off",
    npm_config_registry: indexUrl,
    npm_config_cache: join(home, ".npm"),
    npm_config_update_notifier: "false",
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

/** One server that plays the package index and the trust registry of a cell. */
function startServer(run: Run): Promise<Server> {
  const srv = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const entry = `${req.method} ${url.pathname}`;
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      // Trust registry: every request under /api/ is recorded.
      if (url.pathname.startsWith("/api/")) {
        run.registry.push(entry);
        if (req.method === "POST" && url.pathname === "/api/v1/trust/batch") {
          // The registry has none of the names it is asked about.
          const asked = (JSON.parse(body) as { packages: { name: string }[] }).packages;
          return send(200, {
            results: asked.map(({ name }) => ({ name, packageId: null })),
            total: asked.length,
          });
        }
        if (req.method === "POST" && url.pathname === "/api/v1/contribute") return send(200, {});
        if (req.method === "POST" && url.pathname === "/api/v1/trust/publish") {
          return send(200, { accepted: true });
        }
        return send(404, { error: "package not found" });
      }
      // Package index: packument and tarball of the one package it has.
      run.index.push(entry);
      if (req.method === "GET" && url.pathname === `/${PACKAGE}`) {
        return send(200, {
          name: PACKAGE,
          "dist-tags": { latest: "1.0.0" },
          versions: {
            "1.0.0": {
              name: PACKAGE,
              version: "1.0.0",
              dist: {
                tarball: `${base}/${PACKAGE}/-/${tarballName}`,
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
      return send(404, { error: "Not found" });
    });
  });
  return new Promise((resolveServer) => srv.listen(0, "127.0.0.1", () => resolveServer(srv)));
}

async function runCell(name: CellName): Promise<Run> {
  const spec: CellSpec = CELLS[name];
  const home = join(scratch, "cells", name);
  mkdirSync(join(home, ".opena2a"), { recursive: true });
  if (spec.config !== undefined) writeFileSync(join(home, ".opena2a", "config.json"), spec.config);

  const run: Run = { code: null, stdout: "", stderr: "", registry: [], index: [] };
  const server = await startServer(run);
  servers.push(server);
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return new Promise((resolveRun, reject) => {
    const child = spawn(
      process.execPath,
      [CLI_PATH, ...spec.args({ manifest, mixedManifest }), "--registry-url", baseUrl],
      { cwd: home, env: cellEnv(home, baseUrl), stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdout.on("data", (chunk) => (run.stdout += chunk));
    child.stderr.on("data", (chunk) => (run.stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      run.code = code;
      resolveRun(run);
    });
    // stdin is a pipe that ends: no question is asked of it.
    child.stdin.end();
  });
}

async function runAll(concurrency: number): Promise<void> {
  const names = Object.keys(CELLS) as CellName[];
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const name = names[next++];
      runs.set(name, await runCell(name));
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
}

beforeAll(async () => {
  if (!existsSync(CLI_PATH)) return;
  scratch = mkdtempSync(join(tmpdir(), "ai-trust-no-registry-"));

  // The package the local package index serves, packed from two files.
  const source = join(scratch, "source");
  mkdirSync(source);
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: PACKAGE, version: "1.0.0" }));
  writeFileSync(join(source, "index.js"), "module.exports = 1;\n");
  execFileSync("npm", ["pack", "--pack-destination", scratch], {
    cwd: source,
    env: cellEnv(join(scratch, "pack-home"), "http://127.0.0.1:9"),
    stdio: "pipe",
  });
  tarballName = readdirSync(scratch).find((f) => f.endsWith(".tgz")) ?? "";
  tarball = readFileSync(join(scratch, tarballName));

  // The dependency files `audit` reads: one names the package the index
  // has, the other also names one it does not have.
  const project = join(scratch, "project");
  mkdirSync(project);
  manifest = join(project, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({ name: "project", version: "1.0.0", dependencies: { [PACKAGE]: "1.0.0" } }),
  );
  const mixed = join(scratch, "mixed");
  mkdirSync(mixed);
  mixedManifest = join(mixed, "package.json");
  writeFileSync(
    mixedManifest,
    JSON.stringify({
      name: "mixed",
      version: "1.0.0",
      dependencies: { [PACKAGE]: "1.0.0", [ABSENT]: "1.0.0" },
    }),
  );

  await runAll(6);
}, 600000);

afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

function cell(name: CellName): Run {
  const run = runs.get(name);
  if (!run) throw new Error(`cell ${name} did not run`);
  return run;
}

function stderrLines(run: Run): string[] {
  return run.stderr.split("\n").map((l) => l.trimEnd());
}

describe.skipIf(!existsSync(CLI_PATH))("--no-registry", () => {
  describe("check <name>", () => {
    it("sends the trust registry nothing, downloads the package and ends as a local scan ends", () => {
      const run = cell("checkNoRegistry");
      expect(run.registry).toEqual([]);
      expect(run.index).toContain(`GET /${PACKAGE}`);
      expect(run.index).toContain(`GET /${PACKAGE}/-/${tarballName}`);
      expect(run.code).toBe(0);
      const json = JSON.parse(run.stdout);
      expect(json.name).toBe(PACKAGE);
      expect(json.source).toBe("scan");
      expect(json.found).toBe(true);
    });

    it("carries no registry score and no registry error", () => {
      const json = JSON.parse(cell("checkNoRegistry").stdout);
      expect(json).not.toHaveProperty("registry");
      expect(json).not.toHaveProperty("registryError");
    });

    it("prints one line on stderr that says the registry was not asked", () => {
      const lines = stderrLines(cell("checkNoRegistry"));
      expect(lines.filter((l) => l === NOT_ASKED)).toEqual([NOT_ASKED]);
      expect(cell("checkNoRegistry").stderr).not.toContain("Registry lookup failed");
    });

    it("gives the same scan as the run without the flag, which records the lookup (control)", () => {
      const control = cell("checkControl");
      expect(control.registry).toContain("GET /api/v1/trust/query");
      expect(control.code).toBe(0);
      expect(control.stderr).not.toContain(NOT_ASKED);
      const withFlag = JSON.parse(cell("checkNoRegistry").stdout);
      const without = JSON.parse(control.stdout);
      expect(withFlag.verdict).toBe(without.verdict);
      expect(withFlag.trustScore).toBe(without.trustScore);
      expect(withFlag.trustLevel).toBe(without.trustLevel);
    });

    it("prints the scan result as text, and its rerun line keeps the flag", () => {
      const run = cell("checkNoRegistryText");
      expect(run.registry).toEqual([]);
      expect(run.code).toBe(0);
      expect(run.stdout).toContain(PACKAGE);
      expect(run.stdout).not.toMatch(/registry score/i);
      expect(stderrLines(run)).toContain(NOT_ASKED);
    });

    it("reads the flag before the command as well", () => {
      const run = cell("checkFlagFirst");
      expect(run.registry).toEqual([]);
      expect(run.code).toBe(0);
      expect(JSON.parse(run.stdout).source).toBe("scan");
    });
  });

  describe("check mcp:<name> and skill:<name>", () => {
    it("reads no narrative and scans the package", () => {
      for (const name of ["checkMcpNoRegistry", "checkSkillNoRegistry"] as const) {
        const run = cell(name);
        expect(run.registry).toEqual([]);
        expect(run.index).toContain(`GET /${PACKAGE}`);
        expect(run.code).toBe(0);
        expect(JSON.parse(run.stdout).source).toBe("scan");
        expect(stderrLines(run)).toContain(NOT_ASKED);
      }
    });

    it("without the flag reads the narrative and looks the package up (control)", () => {
      const control = cell("checkMcpControl");
      expect(control.registry).toContain("GET /api/v1/trust/narrative");
      expect(control.registry).toContain("GET /api/v1/trust/query");
    });
  });

  describe("audit <file>", () => {
    it("sends the trust registry nothing and scans every dependency, as --scan-missing does", () => {
      const run = cell("auditNoRegistry");
      expect(run.registry).toEqual([]);
      expect(run.index).toContain(`GET /${PACKAGE}`);
      expect(run.index).toContain(`GET /${PACKAGE}/-/${tarballName}`);
      const json = JSON.parse(run.stdout);
      expect(json.registryAsked).toBe(false);
      expect(json.meta).toEqual({ total: 1, found: 1, notFound: 0 });
      expect(json.results).toHaveLength(1);
      expect(json.results[0].name).toBe(PACKAGE);
      expect(json.results[0].found).toBe(true);
      expect(json.results[0].scanStatus).toBe("local");
      expect(json.results[0].ecosystem).toBe("npm");
    });

    it("prints one line on stderr that says the registry was not asked, and asks no question", () => {
      const run = cell("auditNoRegistry");
      expect(stderrLines(run).filter((l) => l === NOT_ASKED)).toEqual([NOT_ASKED]);
      expect(run.stderr).not.toContain("[Y/n]");
      expect(run.stderr).not.toContain("missing package");
      expect(run.stderr).toContain("Scanning 1 package(s)...");
    });

    it("ends as the run with --scan-missing ends, which records the batch (control)", () => {
      const control = cell("auditControl");
      expect(control.registry).toContain("POST /api/v1/trust/batch");
      expect(control.stderr).not.toContain(NOT_ASKED);
      const withFlag = JSON.parse(cell("auditNoRegistry").stdout);
      const without = JSON.parse(control.stdout);
      expect(cell("auditNoRegistry").code).toBe(control.code);
      expect(withFlag.results[0].found).toBe(without.results[0].found);
      expect(withFlag.results[0].scanStatus).toBe(without.results[0].scanStatus);
      expect(withFlag.results[0].verdict).toBe(without.results[0].verdict);
      expect(withFlag.results[0].trustScore).toBe(without.results[0].trustScore);
      expect(withFlag.results[0].trustLevel).toBe(without.results[0].trustLevel);
    });

    it("says 'Registry not asked' where the report would say the registry has no data", () => {
      const run = cell("auditNoRegistryText");
      expect(run.registry).toEqual([]);
      // The dependency the package index does not have was not scanned.
      expect(run.code).toBe(2);
      expect(run.stdout).toContain(PACKAGE);
      expect(run.stdout).toContain(ABSENT);
      expect(run.stdout).toContain("Registry not asked");
      expect(run.stdout).toContain(
        `Audit failed: 1 dependency was not scanned (Registry not asked): ${ABSENT}`,
      );
      expect(run.stdout).not.toMatch(/not in the registry|not found in registry|Not in registry/i);
      expect(run.stdout).not.toContain("NO DATA");
      expect(run.stdout).not.toContain("--scan-missing");
      // Each next step keeps the flag: none asks the registry about a name
      // the audit did not send.
      const checks = run.stdout.split("\n").filter((l) => l.includes("ai-trust check "));
      expect(checks.length).toBeGreaterThan(0);
      for (const line of checks) expect(line).toMatch(/ --no-registry$/);
    });

    it("without the flag says the registry does not have that dependency (control)", () => {
      const control = cell("auditControlText");
      expect(control.registry).toContain("POST /api/v1/trust/batch");
      expect(control.code).toBe(2);
      expect(control.stdout).toContain(
        `Audit failed: 1 dependency is not in the registry and was not scanned: ${ABSENT}`,
      );
      expect(control.stdout).not.toContain("Registry not asked");
    });
  });

  describe("with nothing left to do", () => {
    it("check --no-registry --no-scan is a usage error, exit 1, and sends nothing", () => {
      const run = cell("checkNoRegistryNoScan");
      expect(run.code).toBe(1);
      expect(run.registry).toEqual([]);
      expect(run.index).toEqual([]);
      expect(run.stdout).toBe("");
      expect(run.stderr.trim()).toBe(
        `Error: --no-registry with --no-scan leaves nothing to do: --no-scan only asks the registry, and --no-registry asks it nothing. Usage: ai-trust check <package> --no-registry`,
      );
    });

    it("check --no-registry --no-scan --json prints the usage error as one object on stdout", () => {
      const run = cell("checkNoRegistryNoScanJson");
      expect(run.code).toBe(1);
      expect(run.registry).toEqual([]);
      expect(run.index).toEqual([]);
      expect(Object.keys(JSON.parse(run.stdout))).toEqual(["error"]);
      expect(JSON.parse(run.stdout).error).toContain("--no-registry with --no-scan");
    });

    it("batch --no-registry is a usage error, exit 1, and sends nothing", () => {
      const run = cell("batchNoRegistry");
      expect(run.code).toBe(1);
      expect(run.registry).toEqual([]);
      expect(run.index).toEqual([]);
      expect(run.stdout).toBe("");
      expect(run.stderr.trim()).toBe(
        "Error: batch only asks the registry, and --no-registry asks it nothing. To scan a package on this machine: ai-trust check <package> --no-registry",
      );
    });

    it("batch --no-registry --json prints the usage error as one object on stdout", () => {
      const run = cell("batchNoRegistryJson");
      expect(run.code).toBe(1);
      expect(run.registry).toEqual([]);
      expect(Object.keys(JSON.parse(run.stdout))).toEqual(["error"]);
    });

    it("batch without the flag records the batch (control)", () => {
      expect(cell("batchControl").registry).toContain("POST /api/v1/trust/batch");
    });
  });

  describe("sharing", () => {
    it("check --no-registry --contribute with a saved yes sends nothing and says --no-registry wins", () => {
      const run = cell("checkNoRegistryContribute");
      expect(run.registry).toEqual([]);
      expect(run.code).toBe(0);
      expect(JSON.parse(run.stdout).source).toBe("scan");
      const lines = stderrLines(run);
      expect(lines.filter((l) => l === NO_REGISTRY_WINS)).toEqual([NO_REGISTRY_WINS]);
      expect(lines).toContain(NOT_ASKED);
    });

    it("check --no-registry with a saved yes sends nothing and prints no line about --contribute", () => {
      const run = cell("checkNoRegistrySavedYes");
      expect(run.registry).toEqual([]);
      expect(run.code).toBe(0);
      expect(run.stderr).not.toContain("--contribute");
    });

    it("check --contribute with a saved yes, without the flag, shares the scan (control)", () => {
      const control = cell("checkContributeControl");
      expect(control.registry).toContain("GET /api/v1/trust/query");
      expect(control.registry).toContain("POST /api/v1/contribute");
      expect(control.registry).toContain("POST /api/v1/trust/publish");
      expect(control.stderr).not.toContain(NO_REGISTRY_WINS);
    });

    it("audit --no-registry --contribute with a saved yes sends nothing and says --no-registry wins", () => {
      const run = cell("auditNoRegistryContribute");
      expect(run.registry).toEqual([]);
      expect(JSON.parse(run.stdout).results[0].scanStatus).toBe("local");
      expect(stderrLines(run).filter((l) => l === NO_REGISTRY_WINS)).toEqual([NO_REGISTRY_WINS]);
      // No line about how to share: nothing is shared on this run.
      expect(run.stderr).not.toContain("Share with the community");
    });

    it("audit --scan-missing --contribute with a saved yes, without the flag, shares the scan (control)", () => {
      const control = cell("auditContributeControl");
      expect(control.registry).toContain("POST /api/v1/trust/batch");
      expect(control.registry).toContain("POST /api/v1/contribute");
      expect(control.registry).toContain("POST /api/v1/trust/publish");
    });
  });

  it("is listed in the help beside --registry-url, with what it does", () => {
    const run = cell("help");
    expect(run.code).toBe(0);
    expect(run.registry).toEqual([]);
    const lines = run.stdout.split("\n");
    // The option lines, in order: a description that wraps starts no option.
    const options = lines.filter((l) => /^\s+-/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
    expect(options).toContain("--registry-url");
    expect(options[options.indexOf("--registry-url") + 1]).toBe("--no-registry");
    expect(run.stdout.replace(/\s+/g, " ")).toContain(
      "--no-registry ask the OpenA2A Registry nothing and share nothing with it on this run",
    );
  });
});
