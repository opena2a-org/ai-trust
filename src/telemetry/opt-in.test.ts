/**
 * Tests for contribution opt-in and scan counting.
 *
 * The new behavior:
 * - Config uses `telemetry.scanCount` and `telemetry.contributePromptDismissedAt`
 * - Tip shown after 3rd scan (non-interactive)
 * - No interactive Y/N prompt
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import {
  readContributeChoice,
  shouldPromptContribute,
  incrementScanCount,
  saveContributeChoice,
  recordScanAndMaybeShowTip,
  hasUnmarkedOff,
  recordEarlierNo,
  _resetBackend,
} from "./opt-in.js";
import { decideContribution } from "./decision.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ai-trust-optin-test-"));
}

function cleanupDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function readConfig(tempHome: string): Record<string, unknown> {
  const configPath = path.join(tempHome, "config.json");
  if (!fs.existsSync(configPath)) return {};
  return JSON.parse(fs.readFileSync(configPath, "utf-8"));
}

function writeConfig(
  tempHome: string,
  config: Record<string, unknown>
): void {
  fs.writeFileSync(
    path.join(tempHome, "config.json"),
    JSON.stringify(config, null, 2)
  );
}

describe("readContributeChoice", () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = createTempDir();
    process.env.OPENA2A_HOME = tempHome;
    _resetBackend();
  });

  afterEach(() => {
    cleanupDir(tempHome);
    delete process.env.OPENA2A_HOME;
    _resetBackend();
  });

  it("returns undefined when no config exists", () => {
    expect(readContributeChoice()).toBeUndefined();
  });

  it("returns undefined when config has no contribute section", () => {
    writeConfig(tempHome, { someOtherKey: true });
    expect(readContributeChoice()).toBeUndefined();
  });

  it("returns true when contribute.enabled is true", () => {
    writeConfig(tempHome, { contribute: { enabled: true } });
    expect(readContributeChoice()).toBe(true);
  });

  it("returns false when contribute.enabled is false", () => {
    // readContributeChoice() correctly distinguishes explicit opt-out (false)
    // from not-yet-configured (undefined)
    writeConfig(tempHome, { contribute: { enabled: false } });
    expect(readContributeChoice()).toBe(false);
  });

  it("returns undefined for the defaults @opena2a/shared writes on any save", () => {
    // A scanner before 0.34.0 saves the file on every run, filling in these
    // defaults; no choice was made.
    writeConfig(tempHome, {
      version: 1,
      contribute: { enabled: false, consentedAt: null, consentVersion: "1.0" },
      telemetry: { scanCount: 1, contributePromptDismissedAt: null },
    });
    expect(readContributeChoice()).toBeUndefined();
  });
});

/**
 * A tool that saves ~/.opena2a/config.json through @opena2a/shared 0.1.2:
 * opena2a-cli, and hackmyagent before 0.34.0. Written out from the published
 * package's dist/user-config.js, which ai-trust no longer installs: every save
 * fills in that package's defaults (loadUserConfig, saveUserConfig), and the
 * file is `.opena2a/config.json` under the home directory, whatever
 * OPENA2A_HOME says (getUserConfigDir, getUserConfigPath).
 */
function toolSavingThroughShared(home: string) {
  const file = path.join(home, ".opena2a", "config.json");
  type Section = Record<string, unknown>;
  const defaults = () => ({
    version: 1,
    contribute: { enabled: false, consentedAt: null, consentVersion: "1.0" } as Section,
    registry: { url: "" } as Section,
    llm: { enabled: false, consentedAt: null, consentVersion: "1.0" } as Section,
    preferences: { rememberedChoices: {} } as Section,
    telemetry: { scanCount: 0, contributePromptDismissedAt: null } as Section,
  });
  function load(): ReturnType<typeof defaults> {
    const base = defaults();
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
      return {
        ...base,
        ...parsed,
        contribute: { ...base.contribute, ...parsed.contribute },
        registry: { ...base.registry, ...parsed.registry },
        llm: { ...base.llm, ...parsed.llm },
        preferences: { ...base.preferences, ...parsed.preferences },
        telemetry: { ...base.telemetry, ...parsed.telemetry },
      };
    } catch {
      return base;
    }
  }
  function save(config: ReturnType<typeof defaults>): void {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  }
  return {
    setContributeEnabled(enabled: boolean): void {
      const config = load();
      config.contribute.enabled = enabled;
      config.contribute.consentedAt = enabled ? new Date().toISOString() : null;
      save(config);
    },
    incrementScanCount(): number {
      const config = load();
      config.telemetry.scanCount = ((config.telemetry.scanCount as number) ?? 0) + 1;
      save(config);
      return config.telemetry.scanCount as number;
    },
    dismissContributePrompt(): void {
      const config = load();
      config.telemetry.contributePromptDismissedAt = new Date().toISOString();
      save(config);
    },
  };
}

// HOME is a temporary directory and OPENA2A_HOME is unset, as on a person's
// machine, so the store is ~/.opena2a/config.json: the file the other
// OpenA2A tools write, and the one ai-trust wrote through @opena2a/shared
// before it kept the store itself.
describe("readContributeChoice on ~/.opena2a/config.json, the file other OpenA2A tools write", () => {
  let sharedConfig: ReturnType<typeof toolSavingThroughShared>;
  let tempHome: string;
  let savedHome: string | undefined;

  beforeEach(() => {
    tempHome = createTempDir();
    savedHome = process.env.HOME;
    process.env.HOME = tempHome;
    delete process.env.OPENA2A_HOME;
    _resetBackend();
    sharedConfig = toolSavingThroughShared(tempHome);
  });

  afterEach(() => {
    process.env.HOME = savedHome;
    cleanupDir(tempHome);
    _resetBackend();
  });

  function homeConfig(): { contribute?: Record<string, unknown> } {
    return readConfig(path.join(tempHome, ".opena2a"));
  }

  // The saved files of src/contribution-decision-table.test.ts, read as
  // decision.test.ts reads them.
  it.each([
    ["no", undefined, null],
    ["a true", true, '{"contribute":{"enabled":true,"decidedAt":"2026-01-01T00:00:00.000Z"}}\n'],
    ["a false", false, '{"contribute":{"enabled":false,"decidedAt":"2026-01-01T00:00:00.000Z"}}\n'],
    ['a "true"', undefined, '{"contribute":{"enabled":"true","decidedAt":"2026-01-01T00:00:00.000Z"}}\n'],
    ['a "false"', undefined, '{"contribute":{"enabled":"false","decidedAt":"2026-01-01T00:00:00.000Z"}}\n'],
    ["a not JSON", undefined, '{"contribute":'],
  ])("reads %s config file as %s", (_name, reading, file) => {
    if (file !== null) {
      fs.mkdirSync(path.join(tempHome, ".opena2a"), { recursive: true });
      fs.writeFileSync(path.join(tempHome, ".opena2a", "config.json"), file);
    }
    expect(readContributeChoice()).toBe(reading);
  });

  it("stays not set after another tool's scan saves the file", () => {
    sharedConfig.incrementScanCount();
    expect(homeConfig().contribute).toMatchObject({ enabled: false, consentedAt: null });
    expect(readContributeChoice()).toBeUndefined();
  });

  it.each(["false", "true", 1])(
    "does not read a saved enabled of %j, which is not the boolean true, as consent (#141)",
    (value) => {
      fs.mkdirSync(path.join(tempHome, ".opena2a"), { recursive: true });
      writeConfig(path.join(tempHome, ".opena2a"), { contribute: { enabled: value } });
      expect(readContributeChoice()).toBeUndefined();
      const decision = decideContribution({
        command: "check",
        flag: undefined,
        saved: readContributeChoice(),
        interactive: false,
        scanned: 1,
      });
      expect(decision.send).toBe(false);
    },
  );

  it("keeps a saved off choice through later saves by another tool", () => {
    sharedConfig.incrementScanCount();
    saveContributeChoice(false);
    expect(readContributeChoice()).toBe(false);
    sharedConfig.incrementScanCount();
    expect(readContributeChoice()).toBe(false);
  });

  // ai-trust 0.7.6 saved a "no" with setContributeEnabled(false) and
  // dismissContributePrompt() of @opena2a/shared, and nothing else.

  /**
   * Start from the file a scanner before 0.34.0 leaves after `scans` scans
   * with no choice made.
   */
  function scannerFile(scans: number): void {
    fs.mkdirSync(path.join(tempHome, ".opena2a"), { recursive: true });
    writeConfig(path.join(tempHome, ".opena2a"), {
      version: 1,
      contribute: { enabled: false, consentedAt: null, consentVersion: "1.0" },
      telemetry: { scanCount: scans, contributePromptDismissedAt: null },
    });
  }

  it("reads a no saved by ai-trust 0.7.6 before the third scan as off, and marks it (#133)", () => {
    scannerFile(0);
    expect(hasUnmarkedOff()).toBe(true);
    expect(readContributeChoice()).toBeUndefined();
    sharedConfig.setContributeEnabled(false);
    sharedConfig.dismissContributePrompt();
    const dismissedAt = (readConfig(path.join(tempHome, ".opena2a")) as {
      telemetry: { contributePromptDismissedAt: string };
    }).telemetry.contributePromptDismissedAt;

    expect(readContributeChoice()).toBe(false);
    expect(homeConfig().contribute).toMatchObject({ enabled: false, decidedAt: dismissedAt });
    expect(hasUnmarkedOff()).toBe(false);

    // Three more scans would have hidden the no without the mark.
    for (let i = 0; i < 3; i++) sharedConfig.incrementScanCount();
    expect(readContributeChoice()).toBe(false);
  });

  it("marks that no before a bundled scanner scan, not only on a read (#133)", () => {
    scannerFile(2);
    sharedConfig.setContributeEnabled(false);
    sharedConfig.dismissContributePrompt();
    expect(recordEarlierNo()).toBe(true);
    // The scan that follows raises the count to 3, the consent tip's.
    sharedConfig.incrementScanCount();
    expect(readContributeChoice()).toBe(false);
    expect(recordEarlierNo()).toBe(false);
  });

  it("cannot tell a no saved from the third scan on from the consent tip, and flags it", () => {
    scannerFile(3);
    sharedConfig.setContributeEnabled(false);
    sharedConfig.dismissContributePrompt();
    expect(recordEarlierNo()).toBe(false);
    expect(readContributeChoice()).toBeUndefined();
    expect(hasUnmarkedOff()).toBe(true);

    saveContributeChoice(false);
    expect(readContributeChoice()).toBe(false);
    expect(hasUnmarkedOff()).toBe(false);
  });

  it("reads the consent tip's dismissal as no choice", () => {
    scannerFile(2);
    // The scanner's third scan counts first, then shows the tip and dismisses it.
    sharedConfig.incrementScanCount();
    // The off in that file is a default, not a choice, so the tip is due.
    expect(shouldPromptContribute()).toBe(true);
    sharedConfig.dismissContributePrompt();
    expect(shouldPromptContribute()).toBe(false);
    expect(readContributeChoice()).toBeUndefined();
    expect(homeConfig().contribute).not.toHaveProperty("decidedAt");
  });

  /** Whether `audit` on a terminal, with no flag, asks to share, on the saved choice. */
  function auditAsks(): boolean {
    return decideContribution({
      command: "audit",
      flag: undefined,
      saved: readContributeChoice(),
      interactive: true,
      scanned: 1,
    }).prompt;
  }

  // opena2a-cli 0.10.13 saves `opena2a config contribute off` with this one
  // call, which writes neither a dismissal nor `decidedAt`.
  it.each([0, 2, 3, 5])(
    "reads an off saved by `opena2a config contribute off` with %i scans counted as no choice, so audit asks (#141)",
    (scans) => {
      scannerFile(scans);
      sharedConfig.setContributeEnabled(false);
      expect(recordEarlierNo()).toBe(false);
      expect(readContributeChoice()).toBeUndefined();
      expect(homeConfig().contribute).not.toHaveProperty("decidedAt");
      expect(auditAsks()).toBe(true);
    },
  );

  it("reads that off as off after a choice saved through ai-trust, so audit does not ask (#141)", () => {
    scannerFile(0);
    saveContributeChoice(true);
    sharedConfig.setContributeEnabled(false);
    expect(readContributeChoice()).toBe(false);
    expect(auditAsks()).toBe(false);
  });

  it("keeps a saved on choice", () => {
    saveContributeChoice(true);
    sharedConfig.incrementScanCount();
    expect(readContributeChoice()).toBe(true);
  });

  // A choice recorded before ai-trust kept the store itself: the file as
  // @opena2a/shared 0.1.2 left it, read with nothing else written.
  it("reads a yes recorded through @opena2a/shared as yes", () => {
    sharedConfig.incrementScanCount();
    sharedConfig.setContributeEnabled(true);
    expect(readContributeChoice()).toBe(true);
    expect(homeConfig().contribute).toMatchObject({ enabled: true });
  });

  it("reads a no recorded through ai-trust on @opena2a/shared as no", () => {
    // What `ai-trust config contribute off` wrote through that package: the
    // off, the dismissal, and the `decidedAt` mark ai-trust adds itself.
    sharedConfig.incrementScanCount();
    sharedConfig.setContributeEnabled(false);
    sharedConfig.dismissContributePrompt();
    const file = path.join(tempHome, ".opena2a", "config.json");
    const config = JSON.parse(fs.readFileSync(file, "utf-8"));
    config.contribute.decidedAt = "2026-06-01T00:00:00.000Z";
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + "\n");

    expect(readContributeChoice()).toBe(false);
    for (let i = 0; i < 5; i++) sharedConfig.incrementScanCount();
    expect(readContributeChoice()).toBe(false);
    expect(shouldPromptContribute()).toBe(false);
  });

  it("reads no choice, and shares nothing, with no file", () => {
    expect(fs.existsSync(path.join(tempHome, ".opena2a"))).toBe(false);
    expect(readContributeChoice()).toBeUndefined();
    for (const command of ["check", "audit"] as const) {
      const decision = decideContribution({
        command,
        flag: undefined,
        saved: readContributeChoice(),
        interactive: false,
        scanned: 1,
      });
      expect(decision.send).toBe(false);
    }
    // Reading wrote nothing.
    expect(fs.existsSync(path.join(tempHome, ".opena2a"))).toBe(false);
  });

  it("keeps the scan count and the tip dismissal another tool recorded", () => {
    for (let i = 0; i < 4; i++) sharedConfig.incrementScanCount();
    sharedConfig.dismissContributePrompt();
    const dismissedAt = (readConfig(path.join(tempHome, ".opena2a")) as {
      telemetry: { contributePromptDismissedAt: string };
    }).telemetry.contributePromptDismissedAt;

    // Dismissed within the last 30 days: no tip, and the count goes on from 4.
    expect(shouldPromptContribute()).toBe(false);
    expect(incrementScanCount()).toBe(5);
    expect(readConfig(path.join(tempHome, ".opena2a")).telemetry).toMatchObject({
      scanCount: 5,
      contributePromptDismissedAt: dismissedAt,
    });
  });

  it("saves a choice as @opena2a/shared did: the time of a yes, null for a no, the consent version", () => {
    saveContributeChoice(true);
    expect(homeConfig().contribute).toMatchObject({
      enabled: true,
      consentedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      consentVersion: "1.0",
    });
    saveContributeChoice(false);
    expect(homeConfig().contribute).toMatchObject({
      enabled: false,
      consentedAt: null,
      consentVersion: "1.0",
    });
    expect(readContributeChoice()).toBe(false);
  });

  it.each([
    ["null", "null"],
    ["an array", "[]"],
    ["a contribute section that is a string", '{"contribute":"on","telemetry":7}'],
  ])("reads %s in the file as no choice, and still saves a choice over it", (_name, file) => {
    fs.mkdirSync(path.join(tempHome, ".opena2a"), { recursive: true });
    fs.writeFileSync(path.join(tempHome, ".opena2a", "config.json"), file);
    expect(readContributeChoice()).toBeUndefined();
    expect(shouldPromptContribute()).toBe(false);
    expect(incrementScanCount()).toBe(1);
    saveContributeChoice(false);
    expect(readContributeChoice()).toBe(false);
  });
});

describe("the store is ai-trust's own", () => {
  const SRC = path.resolve(__dirname, "..");
  const sources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) ? [full] : [];
    });
  // require("..."), import("...") and import/export ... from "...", with the
  // package itself or a path inside it.
  const LOADS_SHARED =
    /(?:\brequire\s*\(|\bimport\s*\(|\bfrom\s|\bimport\s)\s*["'`]@opena2a\/shared(?:\/[^"'`]*)?["'`]/;

  it("nothing under src/ requires or imports @opena2a/shared", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(50);
    const loading = files.filter((file) => LOADS_SHARED.test(fs.readFileSync(file, "utf-8")));
    expect(loading.map((file) => path.relative(SRC, file))).toEqual([]);
  });

  it("that search finds each way of loading the package", () => {
    const pkg = ["@opena2a", "shared"].join("/");
    for (const line of [
      `const shared = require("${pkg}");`,
      `const shared = require('${pkg}');`,
      `const shared = await import("${pkg}");`,
      `import { isContributeEnabled } from "${pkg}";`,
      `import "${pkg}";`,
      `export * from "${pkg}/dist/user-config.js";`,
    ]) {
      expect(LOADS_SHARED.test(line), line).toBe(true);
    }
    expect(LOADS_SHARED.test(`/** The config file as ${pkg} saves it. */`)).toBe(false);
  });

  it("package.json names @opena2a/shared in no dependency list", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(SRC, "..", "package.json"), "utf-8"));
    for (const list of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      expect(Object.keys(pkg[list] ?? {}), list).not.toContain("@opena2a/shared");
    }
    expect(pkg.overrides).toBeUndefined();
  });

  it("OPENA2A_HOME moves the store, and nothing is written under the home directory", () => {
    const home = createTempDir();
    const other = createTempDir();
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.OPENA2A_HOME = other;
    _resetBackend();
    try {
      saveContributeChoice(true);
      expect(readContributeChoice()).toBe(true);
      expect(fs.existsSync(path.join(other, "config.json"))).toBe(true);
      expect(fs.existsSync(path.join(home, ".opena2a"))).toBe(false);
    } finally {
      process.env.HOME = savedHome;
      delete process.env.OPENA2A_HOME;
      _resetBackend();
      cleanupDir(home);
      cleanupDir(other);
    }
  });
});

describe("incrementScanCount", () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = createTempDir();
    process.env.OPENA2A_HOME = tempHome;
    _resetBackend();
  });

  afterEach(() => {
    cleanupDir(tempHome);
    delete process.env.OPENA2A_HOME;
    _resetBackend();
  });

  it("creates config with telemetry.scanCount=1 on first call", () => {
    incrementScanCount();
    const config = readConfig(tempHome);
    expect(
      (config.telemetry as Record<string, unknown>).scanCount
    ).toBe(1);
  });

  it("increments telemetry.scanCount on subsequent calls", () => {
    incrementScanCount();
    incrementScanCount();
    incrementScanCount();
    const config = readConfig(tempHome);
    expect(
      (config.telemetry as Record<string, unknown>).scanCount
    ).toBe(3);
  });

  it("preserves existing config fields", () => {
    writeConfig(tempHome, {
      registry: { url: "https://custom.registry" },
    });
    incrementScanCount();
    const config = readConfig(tempHome);
    expect(
      (config.registry as Record<string, unknown>).url
    ).toBe("https://custom.registry");
    expect(
      (config.telemetry as Record<string, unknown>).scanCount
    ).toBe(1);
  });
});

describe("saveContributeChoice", () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = createTempDir();
    process.env.OPENA2A_HOME = tempHome;
    _resetBackend();
  });

  afterEach(() => {
    cleanupDir(tempHome);
    delete process.env.OPENA2A_HOME;
    _resetBackend();
  });

  it("saves enabled=true", () => {
    saveContributeChoice(true);
    expect(readContributeChoice()).toBe(true);
  });

  it("saves enabled=false and dismisses prompt", () => {
    saveContributeChoice(false);
    const config = readConfig(tempHome);
    expect(
      (config.contribute as Record<string, unknown>).enabled
    ).toBe(false);
    // Dismissing sets contributePromptDismissedAt
    expect(
      (config.telemetry as Record<string, unknown>).contributePromptDismissedAt
    ).toBeTruthy();
  });

  it("creates config file with restricted permissions", () => {
    saveContributeChoice(true);
    const configPath = path.join(tempHome, "config.json");
    const stat = fs.statSync(configPath);
    const mode = (stat.mode & 0o777).toString(8);
    expect(mode).toBe("600");
  });
});

describe("shouldPromptContribute", () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = createTempDir();
    process.env.OPENA2A_HOME = tempHome;
    _resetBackend();
  });

  afterEach(() => {
    cleanupDir(tempHome);
    delete process.env.OPENA2A_HOME;
    _resetBackend();
  });

  it("returns false when already opted in", () => {
    writeConfig(tempHome, { contribute: { enabled: true } });
    expect(shouldPromptContribute()).toBe(false);
  });

  it("returns false when already opted out", () => {
    writeConfig(tempHome, { contribute: { enabled: false } });
    expect(shouldPromptContribute()).toBe(false);
  });

  it("returns false when scan count is below 3", () => {
    writeConfig(tempHome, { telemetry: { scanCount: 2 } });
    expect(shouldPromptContribute()).toBe(false);
  });

  it("returns true when scan count reaches 3 and not dismissed", () => {
    writeConfig(tempHome, { telemetry: { scanCount: 3 } });
    expect(shouldPromptContribute()).toBe(true);
  });

  it("returns false when dismissed within cooldown period", () => {
    writeConfig(tempHome, {
      telemetry: {
        scanCount: 5,
        contributePromptDismissedAt: new Date().toISOString(),
      },
    });
    expect(shouldPromptContribute()).toBe(false);
  });

  it("returns true when dismissed more than 30 days ago", () => {
    const oldDate = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    writeConfig(tempHome, {
      telemetry: {
        scanCount: 10,
        contributePromptDismissedAt: oldDate.toISOString(),
      },
    });
    expect(shouldPromptContribute()).toBe(true);
  });
});

describe("recordScanAndMaybeShowTip", () => {
  let tempHome: string;

  beforeEach(() => {
    tempHome = createTempDir();
    process.env.OPENA2A_HOME = tempHome;
    _resetBackend();
  });

  afterEach(() => {
    cleanupDir(tempHome);
    delete process.env.OPENA2A_HOME;
    _resetBackend();
  });

  it("returns null before 3rd scan", () => {
    expect(recordScanAndMaybeShowTip()).toBeNull(); // scan 1
    expect(recordScanAndMaybeShowTip()).toBeNull(); // scan 2
  });

  it("returns tip string on 3rd scan", () => {
    recordScanAndMaybeShowTip(); // scan 1
    recordScanAndMaybeShowTip(); // scan 2
    const tip = recordScanAndMaybeShowTip(); // scan 3
    expect(tip).toBeTruthy();
    expect(tip).toContain("Tip:");
    expect(tip).toContain("ai-trust config contribute on");
  });

  // `check` needs a package name: `ai-trust check --contribute` stops with
  // "missing required argument 'name'" (#123).
  it("cites the one-scan command with a package name", () => {
    recordScanAndMaybeShowTip(); // scan 1
    recordScanAndMaybeShowTip(); // scan 2
    const tip = recordScanAndMaybeShowTip(); // scan 3
    expect(tip).toContain("ai-trust check <package> --contribute");
    expect(tip).not.toContain("check --contribute");
  });

  it("cites the one-scan command under the prefix opena2a-cli sets", () => {
    process.env.AI_TRUST_CLI_PREFIX = "opena2a registry";
    try {
      recordScanAndMaybeShowTip(); // scan 1
      recordScanAndMaybeShowTip(); // scan 2
      const tip = recordScanAndMaybeShowTip(); // scan 3
      expect(tip).toContain("opena2a registry <package> --contribute");
      expect(tip).not.toContain("ai-trust check");
    } finally {
      delete process.env.AI_TRUST_CLI_PREFIX;
    }
  });

  it("calls shared results pseudonymous, not anonymized (#141)", () => {
    // A contribution carries a per-device contributor token.
    recordScanAndMaybeShowTip(); // scan 1
    recordScanAndMaybeShowTip(); // scan 2
    const tip = recordScanAndMaybeShowTip(); // scan 3
    expect(tip).toContain("Share pseudonymous results");
    expect(tip).not.toMatch(/anonym/i);
  });

  it("returns null after tip is shown (cooldown)", () => {
    recordScanAndMaybeShowTip(); // 1
    recordScanAndMaybeShowTip(); // 2
    recordScanAndMaybeShowTip(); // 3 -> tip shown
    const fourth = recordScanAndMaybeShowTip(); // 4 -> cooldown
    expect(fourth).toBeNull();
  });

  it("increments scan count each time", () => {
    recordScanAndMaybeShowTip();
    recordScanAndMaybeShowTip();
    const config = readConfig(tempHome);
    expect(
      (config.telemetry as Record<string, unknown>).scanCount
    ).toBe(2);
  });
});
