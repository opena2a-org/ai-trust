/**
 * Contribution Consent and Scan Counting
 *
 * Manages the user's consent to share pseudonymous scan findings
 * with the OpenA2A Registry. Uses a delayed consent tip shown
 * after the 3rd scan (non-interactive, no blocking prompts).
 *
 * The choice, the scan count and the tip dismissal are kept in
 * ~/.opena2a/config.json (or $OPENA2A_HOME/config.json), which this
 * module reads and writes itself. It is the file, and these are the keys,
 * that the other OpenA2A tools keep the same three values in.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { homedir } from "os";
import { checkCitation } from "../utils/cli-prefix.js";

// ---------------------------------------------------------------------------
// The store: the config file
// ---------------------------------------------------------------------------

interface ConfigBackend {
  isContributeEnabled(): boolean;
  setContributeEnabled(enabled: boolean): void;
  incrementScanCount(): number;
  getScanCount(): number;
  shouldPromptContribute(): boolean;
  dismissContributePrompt(): void;
}

/** Resolved backend -- lazy-initialized on first call. */
let _backend: ConfigBackend | undefined;

function resolveBackend(): ConfigBackend {
  if (!_backend) _backend = createLocalBackend();
  return _backend;
}

interface Opena2aConfig {
  contribute?: {
    enabled?: boolean;
    consentedAt?: string | null;
    /** Version of the consent text the choice answers. */
    consentVersion?: string;
    /** When ai-trust last saved an explicit on/off choice. */
    decidedAt?: string;
  };
  telemetry?: {
    scanCount?: number;
    contributePromptDismissedAt?: string;
  };
  [key: string]: unknown;
}

/** Version of the consent text a recorded choice answers. */
const CONSENT_VERSION = "1.0";

function getConfigPath(): string {
  const home =
    process.env.OPENA2A_HOME || join(homedir(), ".opena2a");
  return join(home, "config.json");
}

function readConfig(): Opena2aConfig {
  const configPath = getConfigPath();
  try {
    if (existsSync(configPath)) {
      const parsed: unknown = JSON.parse(readFileSync(configPath, "utf-8"));
      // Only a JSON object is a config. null, an array or a scalar reads as
      // empty, like a file that is not JSON.
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Opena2aConfig;
      }
    }
  } catch {
    // Corrupt config -- treat as empty
  }
  return {};
}

function writeConfig(config: Opena2aConfig): void {
  const configPath = getConfigPath();
  const dir = dirname(configPath);
  // A directory created here holds the consent record: owner only.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", {
    mode: 0o600,
  });
}

/**
 * The `key` section of `config`, for a writer to assign into. Only a JSON
 * object is a section: a string, a number, true or an array is replaced with
 * an empty one, since a scalar throws on assignment and JSON.stringify drops
 * a named property set on an array.
 */
function writableSection<K extends "contribute" | "telemetry">(
  config: Opena2aConfig,
  key: K,
): NonNullable<Opena2aConfig[K]> {
  const held: unknown = config[key];
  if (held === null || typeof held !== "object" || Array.isArray(held)) {
    config[key] = {};
  }
  return config[key] as NonNullable<Opena2aConfig[K]>;
}

/** Cooldown for the consent tip: 30 days after dismissal. */
const TIP_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** The consent tip is shown from this scan count on, as in the other OpenA2A tools. */
const TIP_SCAN_THRESHOLD = 3;

function createLocalBackend(): ConfigBackend {
  return {
    isContributeEnabled(): boolean {
      const config = readConfig();
      return config.contribute?.enabled === true;
    },

    setContributeEnabled(enabled: boolean): void {
      const config = readConfig();
      const contribute = writableSection(config, "contribute");
      contribute.enabled = enabled;
      contribute.consentedAt = enabled ? new Date().toISOString() : null;
      // A version the file already records is kept.
      if (contribute.consentVersion === undefined) {
        contribute.consentVersion = CONSENT_VERSION;
      }
      writeConfig(config);
    },

    incrementScanCount(): number {
      const config = readConfig();
      const telemetry = writableSection(config, "telemetry");
      const scanCount = (telemetry.scanCount ?? 0) + 1;
      telemetry.scanCount = scanCount;
      writeConfig(config);
      return scanCount;
    },

    getScanCount(): number {
      const config = readConfig();
      return config.telemetry?.scanCount ?? 0;
    },

    shouldPromptContribute(): boolean {
      const config = readConfig();
      // Already decided -- do not prompt. An off with no mark of a choice
      // (see hasUnmarkedOff) is what other tools fill in when they save the
      // file, so it is not a decision and the tip is still due.
      if (
        config.contribute?.enabled === true ||
        (config.contribute?.enabled === false && !isUnmarkedOff(config))
      ) {
        return false;
      }
      const count = config.telemetry?.scanCount ?? 0;
      if (count < TIP_SCAN_THRESHOLD) return false;

      // Check cooldown
      const dismissed = config.telemetry?.contributePromptDismissedAt;
      if (dismissed) {
        const dismissedMs = new Date(dismissed).getTime();
        if (Date.now() - dismissedMs < TIP_COOLDOWN_MS) return false;
      }

      return true;
    },

    dismissContributePrompt(): void {
      const config = readConfig();
      writableSection(config, "telemetry").contributePromptDismissedAt =
        new Date().toISOString();
      writeConfig(config);
    },
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Read the saved contribution choice.
 *
 * Returns:
 *   true  - user explicitly opted in
 *   false - user explicitly opted out
 *   undefined - not yet configured
 *
 * Whether a scan is shared is decided by decideContribution (decision.ts)
 * from this value and the command's flags.
 */
export function readContributeChoice(): boolean | undefined {
  const backend = resolveBackend();
  const enabled = backend.isContributeEnabled();
  // If the user hasn't configured yet, return undefined (not false).
  // The store returns true only for the boolean true: a string such as
  // "true" is not consent. Check the raw config to distinguish
  // "not configured" from "opted out".
  if (enabled === true) return true;
  // Check if there's an explicit choice saved
  const contribute = readConfig().contribute;
  if (contribute?.enabled !== false) return undefined;
  if (recordEarlierNo()) return false;
  if (hasUnmarkedOff()) return undefined;
  return false;
}

/**
 * True when the config holds `enabled: false, consentedAt: null` with no
 * `decidedAt`. @opena2a/shared, which opena2a-cli and hackmyagent before
 * 0.34.0 save this file through, writes that pair as its defaults on every
 * save, and that hackmyagent saved on every scan it ran, so on its own it is
 * not a choice. A choice saved through ai-trust carries
 * `decidedAt`, but a "no" saved by ai-trust 0.7.6 does not. That "no" also
 * writes the dismissal timestamp, which the consent tip writes too from the
 * third counted scan on, so only earlierNoTime() tells some of them apart.
 */
export function hasUnmarkedOff(): boolean {
  return isUnmarkedOff(readConfig());
}

function isUnmarkedOff(config: Opena2aConfig): boolean {
  const contribute = config.contribute;
  return (
    contribute?.enabled === false &&
    contribute.consentedAt === null &&
    typeof contribute.decidedAt !== "string"
  );
}

/**
 * The time of a "no" saved without `decidedAt`, or undefined when the config
 * does not show one. Saving a "no" through @opena2a/shared, as ai-trust 0.7.6
 * and `config contribute off` before `decidedAt` did, writes the dismissal
 * timestamp at once. The consent tip writes it only once the scan count is
 * TIP_SCAN_THRESHOLD or more, in @opena2a/shared, in the bundled scanner and
 * in the store above. So an unmarked off with that timestamp and a
 * lower scan count was saved as a "no".
 */
function earlierNoTime(config: Opena2aConfig): string | undefined {
  const dismissedAt = config.telemetry?.contributePromptDismissedAt;
  if (!isUnmarkedOff(config) || typeof dismissedAt !== "string") return undefined;
  const scanCount = config.telemetry?.scanCount ?? 0;
  if (typeof scanCount !== "number" || scanCount >= TIP_SCAN_THRESHOLD) return undefined;
  return dismissedAt;
}

/**
 * Mark a "no" that earlierNoTime() finds with `decidedAt`, set to the time
 * that "no" was saved, and return true; return false when there is none.
 * Each later scan raises the scan count, so without the mark the same file
 * would read as no choice again from the third counted scan on. Called by
 * readContributeChoice() on a saved off, and by runHmaScan() before the
 * bundled scanner runs.
 */
export function recordEarlierNo(): boolean {
  const config = readConfig();
  const decidedAt = earlierNoTime(config);
  if (decidedAt === undefined) return false;
  try {
    writableSection(config, "contribute").decidedAt = decidedAt;
    writeConfig(config);
  } catch {
    // A config that cannot be written still reads as that "no" in this run.
  }
  return true;
}

/**
 * Check whether we should show the contribution tip.
 *
 * Returns true after the 3rd scan if the user hasn't opted in,
 * opted out, or dismissed the tip within the last 30 days.
 */
export function shouldPromptContribute(): boolean {
  return resolveBackend().shouldPromptContribute();
}

/**
 * Increment the scan count. Called after each scan completes,
 * regardless of contribution setting.
 */
export function incrementScanCount(): number {
  return resolveBackend().incrementScanCount();
}

/**
 * Save the user's contribution choice to the config file.
 */
export function saveContributeChoice(enabled: boolean): void {
  resolveBackend().setContributeEnabled(enabled);
  if (!enabled) {
    resolveBackend().dismissContributePrompt();
  }
  // Mark the choice as made, so readContributeChoice() can tell a saved
  // "off" from the defaults other writers of this file fill in.
  const config = readConfig();
  writableSection(config, "contribute").decidedAt = new Date().toISOString();
  writeConfig(config);
}

/**
 * Record a scan and return a consent tip string if the threshold is reached.
 *
 * After the 3rd scan, returns a non-interactive tip encouraging the user
 * to enable contribution. Returns null if tip should not be shown.
 * This replaces the previous interactive Y/N prompt.
 */
export function recordScanAndMaybeShowTip(): string | null {
  incrementScanCount();

  if (!shouldPromptContribute()) return null;

  // Mark as shown so we respect the 30-day cooldown
  resolveBackend().dismissContributePrompt();

  return [
    "",
    "  Tip: Your scans help build community trust data for MCP servers and AI agents.",
    "  Share pseudonymous results so other developers can make informed security decisions.",
    `  Enable: ai-trust config contribute on  (or for one scan: ${checkCitation()} <package> --contribute)`,
    "",
  ].join("\n");
}

/** Reset the store (for testing). */
export function _resetBackend(): void {
  _backend = undefined;
}
