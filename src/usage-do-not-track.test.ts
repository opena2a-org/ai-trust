/**
 * DO_NOT_TRACK turns usage telemetry off, and the output names it.
 *
 * With DO_NOT_TRACK set to anything but an empty value, `0`, `false` or `no`,
 * a tracked command sends no usage event, whatever OPENA2A_TELEMETRY and the
 * saved choice say. `--help`, `telemetry status` and `telemetry on` then name
 * DO_NOT_TRACK as what keeps usage telemetry off, with the step
 * `unset DO_NOT_TRACK`.
 *
 * `audit` is a tracked command; on a manifest with no dependencies it
 * finishes without the Registry. With OPENA2A_TELEMETRY_DEBUG=print the SDK
 * writes one `[opena2a:telemetry]` line on stderr for each event it sends, so
 * the lines are counted. The endpoint is a refused port on loopback: no run
 * here reaches another host.
 *
 * The first block exercises the built `dist/index.js` end-to-end.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import {
  doNotTrack,
  initHonouringDoNotTrack,
  usageOffVariables,
} from "./telemetry/usage-gate.js";
import { helpFooter, onKeptOffByVariable, withEnableSteps } from "./utils/help-footer.js";
import { telemetryJson } from "./utils/telemetry-json.js";

const CLI_PATH = resolve(__dirname, "../dist/index.js");
const STRIP_ANSI = /\x1b\[[0-9;]*m/g;
const EVENT_LINE = /^\[opena2a:telemetry\]/;

let workDir: string;
let manifest: string;
let nextConfigHome = 0;

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), "ai-trust-do-not-track-"));
  manifest = join(workDir, "package.json");
  writeFileSync(manifest, JSON.stringify({ name: "fixture", version: "1.0.0", dependencies: {} }));
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

interface Variables {
  /** Value for DO_NOT_TRACK; omitted means the variable is not set. */
  doNotTrack?: string;
  /** Value for OPENA2A_TELEMETRY; omitted means the variable is not set. */
  telemetry?: string;
  /** A config folder to use again; omitted means a fresh one. */
  configHome?: string;
}

/** A config folder with no saved choice, so the default (on) applies. */
function freshConfigHome(): string {
  return join(workDir, `config-${nextConfigHome++}`);
}

function run(args: string[], variables: Variables = {}): { stdout: string; stderr: string; status: number } {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_OPTIONS: "",
    NO_COLOR: "1",
    XDG_CONFIG_HOME: variables.configHome ?? freshConfigHome(),
    OPENA2A_HOME: join(workDir, "opena2a-home"),
    OPENA2A_TELEMETRY_DEBUG: "print",
    // A refused port on loopback: an event that is sent goes nowhere else.
    OPENA2A_TELEMETRY_URL: "http://127.0.0.1:1/never",
  };
  delete env.DO_NOT_TRACK;
  delete env.OPENA2A_TELEMETRY;
  if (variables.doNotTrack !== undefined) env.DO_NOT_TRACK = variables.doNotTrack;
  if (variables.telemetry !== undefined) env.OPENA2A_TELEMETRY = variables.telemetry;

  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: "utf8",
    timeout: 20000,
    env,
  });
  return {
    stdout: (res.stdout ?? "").replace(STRIP_ANSI, ""),
    stderr: (res.stderr ?? "").replace(STRIP_ANSI, ""),
    status: res.status ?? 1,
  };
}

/** How many usage events the run sent: the debug lines on stderr. */
function eventLines(stderr: string): number {
  return stderr.split("\n").filter((line) => EVENT_LINE.test(line)).length;
}

/** The first line of the help's "Telemetry:" block. */
function telemetryLine(help: string): string {
  const lines = help.split("\n");
  const heading = lines.indexOf("Telemetry:");
  return heading === -1 ? "" : (lines[heading + 1] ?? "").trim();
}

describe("a tracked command under DO_NOT_TRACK", { timeout: 60000 }, () => {
  it("dist/index.js exists", () => {
    expect(existsSync(CLI_PATH)).toBe(true);
  });

  it("DO_NOT_TRACK=1 sends no usage event", () => {
    const res = run(["audit", manifest], { doNotTrack: "1" });
    expect(res.status).toBe(0);
    expect(eventLines(res.stderr)).toBe(0);
  });

  it("DO_NOT_TRACK=1 with OPENA2A_TELEMETRY=on sends no usage event", () => {
    const res = run(["audit", manifest], { doNotTrack: "1", telemetry: "on" });
    expect(res.status).toBe(0);
    expect(eventLines(res.stderr)).toBe(0);
  });

  it("DO_NOT_TRACK=0 with OPENA2A_TELEMETRY=on sends one usage event (the control)", () => {
    const res = run(["audit", manifest], { doNotTrack: "0", telemetry: "on" });
    expect(res.status).toBe(0);
    expect(eventLines(res.stderr)).toBe(1);
    expect(res.stderr).toMatch(/^\[opena2a:telemetry\] .*"name":"audit"/m);
  });

  it("DO_NOT_TRACK=1 sends no usage event after `telemetry on` is saved", () => {
    const configHome = freshConfigHome();
    expect(run(["telemetry", "on"], { configHome }).status).toBe(0);
    const res = run(["audit", manifest], { doNotTrack: "1", configHome });
    expect(res.status).toBe(0);
    expect(eventLines(res.stderr)).toBe(0);
  });
});

describe("output under DO_NOT_TRACK names the variable", { timeout: 60000 }, () => {
  it("--help says usage telemetry is off and gives the step `unset DO_NOT_TRACK`", () => {
    const res = run(["--help"], { doNotTrack: "1" });
    expect(res.status).toBe(0);
    expect(telemetryLine(res.stdout)).toBe(
      "Usage telemetry is off, kept off by DO_NOT_TRACK. Enable: unset DO_NOT_TRACK and run ai-trust telemetry on",
    );
    expect(res.stdout).not.toMatch(/telemetry is on/i);
  });

  it("--help says on, as before, under DO_NOT_TRACK=0", () => {
    const res = run(["--help"], { doNotTrack: "0" });
    expect(telemetryLine(res.stdout)).toMatch(/^Usage telemetry is on\b/);
    expect(res.stdout).not.toContain("DO_NOT_TRACK");
  });

  it("--help names both variables when OPENA2A_TELEMETRY=off is set too", () => {
    const res = run(["--help"], { doNotTrack: "1", telemetry: "off" });
    expect(telemetryLine(res.stdout)).toBe(
      "Usage telemetry is off, kept off by OPENA2A_TELEMETRY and DO_NOT_TRACK. Enable: unset OPENA2A_TELEMETRY, unset DO_NOT_TRACK and run ai-trust telemetry on",
    );
  });

  it("--version reports off", () => {
    const res = run(["--version"], { doNotTrack: "1" });
    expect(res.status).toBe(0);
    expect(res.stderr).toMatch(/Telemetry: off\b/);
  });

  it("`telemetry status` reads off and its toggle line gives the step", () => {
    const res = run(["telemetry", "status"], { doNotTrack: "1" });
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/^ {2}state: +off$/m);
    expect(res.stdout.split("\n")).toContain(
      "  toggle: unset DO_NOT_TRACK and run ai-trust telemetry on",
    );
    expect(res.stdout).not.toContain("OPENA2A_TELEMETRY=on");
  });

  it("`--json telemetry on` answers enabled false and keptOffBy DO_NOT_TRACK, and saves the choice", () => {
    const configHome = freshConfigHome();
    expect(run(["telemetry", "off"], { configHome }).status).toBe(0);

    const on = run(["--json", "telemetry", "on"], { doNotTrack: "1", configHome });
    expect(on.status).toBe(0);
    expect(JSON.parse(on.stdout)).toMatchObject({
      tool: "ai-trust",
      enabled: false,
      keptOffBy: "DO_NOT_TRACK",
    });
    expect(on.stdout).toContain('"enabled": false');
    expect(on.stdout).toContain('"keptOffBy": "DO_NOT_TRACK"');

    // The choice was saved: without the variable, usage telemetry is on.
    const status = run(["--json", "telemetry", "status"], { configHome });
    expect(JSON.parse(status.stdout)).toMatchObject({ enabled: true });
  });

  it("`--json telemetry on` keeps naming OPENA2A_TELEMETRY when that variable is set to off", () => {
    const on = run(["--json", "telemetry", "on"], { doNotTrack: "1", telemetry: "off" });
    expect(JSON.parse(on.stdout)).toMatchObject({ enabled: false, keptOffBy: "OPENA2A_TELEMETRY" });
  });

  it("`telemetry on` says DO_NOT_TRACK keeps it off and gives the step", () => {
    const on = run(["telemetry", "on"], { doNotTrack: "1" });
    expect(on.status).toBe(0);
    const lines = on.stdout.split("\n");
    expect(lines[0]).toBe("Telemetry saved as on for ai-trust, but DO_NOT_TRACK keeps it off.");
    expect(lines).toContain("  Enable: unset DO_NOT_TRACK");
    expect(on.stdout).toMatch(/^ {2}state: +off$/m);
    expect(on.stdout).not.toContain("Telemetry enabled");
  });

  it("no command here sent a usage event", () => {
    for (const args of [["--help"], ["telemetry", "status"], ["telemetry", "on"]]) {
      expect(eventLines(run(args, { doNotTrack: "1", telemetry: "on" }).stderr)).toBe(0);
    }
  });
});

describe("doNotTrack", () => {
  it.each(["1", "true", " yes ", "TRUE", "on", "2"])("is true for %j", (value) => {
    expect(doNotTrack({ DO_NOT_TRACK: value })).toBe(true);
  });

  it.each(["0", "false", "no", "", "  ", " 0 ", "False", "NO"])("is false for %j", (value) => {
    expect(doNotTrack({ DO_NOT_TRACK: value })).toBe(false);
  });

  it("is false when the variable is not set", () => {
    expect(doNotTrack({})).toBe(false);
    expect(doNotTrack({ OPENA2A_TELEMETRY: "off" })).toBe(false);
  });
});

describe("usageOffVariables", () => {
  it("names each variable that keeps usage telemetry off, OPENA2A_TELEMETRY first", () => {
    expect(usageOffVariables({})).toEqual([]);
    expect(usageOffVariables({ OPENA2A_TELEMETRY: "on", DO_NOT_TRACK: "0" })).toEqual([]);
    expect(usageOffVariables({ OPENA2A_TELEMETRY: "OFF" })).toEqual(["OPENA2A_TELEMETRY"]);
    expect(usageOffVariables({ OPENA2A_TELEMETRY: "on", DO_NOT_TRACK: "1" })).toEqual(["DO_NOT_TRACK"]);
    expect(usageOffVariables({ OPENA2A_TELEMETRY: "no", DO_NOT_TRACK: "true" })).toEqual([
      "OPENA2A_TELEMETRY",
      "DO_NOT_TRACK",
    ]);
  });
});

describe("initHonouringDoNotTrack", () => {
  it("runs init with OPENA2A_TELEMETRY=off while DO_NOT_TRACK is set, then puts the old value back", async () => {
    const env: Record<string, string | undefined> = { DO_NOT_TRACK: "1", OPENA2A_TELEMETRY: "on" };
    let seen: string | undefined;
    const result = await initHonouringDoNotTrack(async () => {
      seen = env.OPENA2A_TELEMETRY;
      return "started";
    }, env);
    expect(result).toBe("started");
    expect(seen).toBe("off");
    expect(env).toEqual({ DO_NOT_TRACK: "1", OPENA2A_TELEMETRY: "on" });
  });

  it("removes OPENA2A_TELEMETRY again when it was not set", async () => {
    const env: Record<string, string | undefined> = { DO_NOT_TRACK: "yes" };
    let seen: string | undefined;
    await initHonouringDoNotTrack(() => {
      seen = env.OPENA2A_TELEMETRY;
    }, env);
    expect(seen).toBe("off");
    expect("OPENA2A_TELEMETRY" in env).toBe(false);
  });

  it("restores OPENA2A_TELEMETRY when init throws", async () => {
    const env: Record<string, string | undefined> = { DO_NOT_TRACK: "1", OPENA2A_TELEMETRY: "on" };
    await expect(
      initHonouringDoNotTrack(() => {
        throw new Error("init failed");
      }, env),
    ).rejects.toThrow("init failed");
    expect(env.OPENA2A_TELEMETRY).toBe("on");

    const unset: Record<string, string | undefined> = { DO_NOT_TRACK: "1" };
    await expect(
      initHonouringDoNotTrack(async () => {
        throw new Error("init failed");
      }, unset),
    ).rejects.toThrow("init failed");
    expect("OPENA2A_TELEMETRY" in unset).toBe(false);
  });

  it.each([undefined, "0", "false", "no", ""])("leaves the environment alone when DO_NOT_TRACK is %j", async (value) => {
    const env: Record<string, string | undefined> = { OPENA2A_TELEMETRY: "on" };
    if (value !== undefined) env.DO_NOT_TRACK = value;
    let seen: string | undefined;
    await initHonouringDoNotTrack(() => {
      seen = env.OPENA2A_TELEMETRY;
    }, env);
    expect(seen).toBe("on");
    expect(env.OPENA2A_TELEMETRY).toBe("on");
  });
});

describe("the wording for each variable that keeps usage telemetry off", () => {
  const STATUS = "ai-trust telemetry\n  state:       off\n\n  toggle: 'ai-trust telemetry on'  or  OPENA2A_TELEMETRY=on";

  it("helpFooter keeps the line it gave for OPENA2A_TELEMETRY alone and for a saved off", () => {
    const line = "  Usage telemetry is off. Enable: unset OPENA2A_TELEMETRY and run ai-trust telemetry on";
    expect(helpFooter(false, undefined).split("\n")[2]).toBe(line);
    expect(helpFooter(false, undefined, ["OPENA2A_TELEMETRY"]).split("\n")[2]).toBe(line);
  });

  it("helpFooter names DO_NOT_TRACK when it keeps usage telemetry off", () => {
    expect(helpFooter(false, undefined, ["DO_NOT_TRACK"]).split("\n")[2]).toBe(
      "  Usage telemetry is off, kept off by DO_NOT_TRACK. Enable: unset DO_NOT_TRACK and run ai-trust telemetry on",
    );
  });

  it("withEnableSteps gives the step for DO_NOT_TRACK", () => {
    expect(withEnableSteps(STATUS, ["DO_NOT_TRACK"])).toBe(
      "ai-trust telemetry\n  state:       off\n\n  toggle: unset DO_NOT_TRACK and run ai-trust telemetry on",
    );
  });

  it("onKeptOffByVariable names DO_NOT_TRACK, alone and beside OPENA2A_TELEMETRY", () => {
    expect(onKeptOffByVariable(STATUS, ["DO_NOT_TRACK"])).toBe(
      "Telemetry saved as on for ai-trust, but DO_NOT_TRACK keeps it off.\n  state:       off\n\n  Enable: unset DO_NOT_TRACK",
    );
    expect(onKeptOffByVariable(STATUS, ["OPENA2A_TELEMETRY", "DO_NOT_TRACK"])).toBe(
      "Telemetry saved as on for ai-trust, but OPENA2A_TELEMETRY and DO_NOT_TRACK keep it off.\n  state:       off\n\n  Enable: unset OPENA2A_TELEMETRY and unset DO_NOT_TRACK",
    );
  });

  it("telemetryJson carries keptOffBy only when a variable is given", () => {
    const status = { enabled: false, installId: "id", configPath: "/config", policyURL: "https://opena2a.org/telemetry" };
    expect(telemetryJson("ai-trust", status)).not.toHaveProperty("keptOffBy");
    expect(telemetryJson("ai-trust", status, "DO_NOT_TRACK").keptOffBy).toBe("DO_NOT_TRACK");
    expect(telemetryJson("ai-trust", status, "OPENA2A_TELEMETRY").keptOffBy).toBe("OPENA2A_TELEMETRY");
  });
});
