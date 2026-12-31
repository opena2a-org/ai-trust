/**
 * Community Contribution Module
 *
 * Delegates to @opena2a/contribute for queue management and batch submission.
 *
 * Queue file: ~/.opena2a/contribute-queue.json
 * Endpoint:   POST <registry of the run>/api/v1/contribute
 *
 * The queue file is the contribute library's and is shared with the other
 * OpenA2A tools, so it can hold summaries they queued. It is written and
 * sent, with the contributor token, only by a run that uses the default
 * registry (https://api.oa2a.org), and only such a run signs its scans as
 * first-party. A run given another registry with --registry-url shares its
 * own scans with that registry and nothing more: the scan ping, the
 * summaries under the word "anonymous" and the per-check results unsigned,
 * and it neither reads nor writes the queue.
 *
 * PRIVACY: Only summary statistics are sent (package name and version,
 * totalChecks, passed, severity counts, score, verdict), with the
 * pseudonymous contributor token when contribution is saved as on and with
 * the word "anonymous" in its place otherwise. No file paths, no source
 * code, no raw finding descriptions, no PII.
 */

import {
  contribute,
  getContributorToken,
  isContributeEnabled,
  queueEvent,
  submitBatch,
  type ContributionEvent as SharedContributionEvent,
  type ContributionBatch as SharedContributionBatch,
} from "@opena2a/contribute";
import { firstPartySignerFromEnv } from "@opena2a/registry-client";
import chalk from "chalk";
import { type as osType } from "os";
import { createRequire } from "node:module";
import type { HmaFinding } from "../scanner/hma.js";
import type { ScanResult } from "../scanner/index.js";
import { createRegistryClient } from "../utils/registry-client.js";
import { DEFAULT_REGISTRY_URL, isDefaultRegistry } from "../utils/registry-url.js";
import { buildScanSubmission } from "./publish.js";

const require = createRequire(import.meta.url);
const pkg = require("../../package.json");
const VERSION: string = pkg.version;

// ---------------------------------------------------------------------------
// Re-export types (backward compatibility for callers importing from here)
// ---------------------------------------------------------------------------

/** Anonymized finding sent to the registry. Only check ID, result, and severity. */
export interface ContributionFinding {
  checkId: string;
  result: "pass" | "fail";
  severity: string;
}

/** Legacy payload type. Callers should migrate to queueScanResult(). */
export interface ContributionPayload {
  contributorToken: string;
  packageName: string;
  packageVersion: string;
  ecosystem: "npm" | "pypi" | "github";
  scanTimestamp: string;
  findings: ContributionFinding[];
  aiTrustVersion: string;
  osType: "linux" | "macos" | "windows";
}

/** Re-export ContributionEvent from the shared library. */
export type ContributionEvent = SharedContributionEvent;

/** Re-export ContributionBatch from the shared library. */
export type ContributionBatch = SharedContributionBatch;

// ---------------------------------------------------------------------------
// Contributor token (delegated to @opena2a/contribute)
// ---------------------------------------------------------------------------

/**
 * Generate a stable per-device contributor token.
 * Delegates to @opena2a/contribute. SHA256(hostname + username + random salt
 * stored at ~/.opena2a/contributor-salt). The token is a pseudonymous
 * per-device identifier: it links contributions from the same device to each
 * other, while the hostname and username themselves are never sent.
 */
export { getContributorToken as generateContributorToken };

// ---------------------------------------------------------------------------
// OS type resolution
// ---------------------------------------------------------------------------

function resolveOsType(): "linux" | "macos" | "windows" {
  const t = osType();
  if (t === "Darwin") return "macos";
  if (t === "Windows_NT") return "windows";
  return "linux";
}

// ---------------------------------------------------------------------------
// Verdict computation
// ---------------------------------------------------------------------------

/** "fail" with a failed critical check, "warn" with a failed high check, else "pass". */
function verdictFromCounts(critical: number, high: number): string {
  if (critical > 0) return "fail";
  if (high > 0) return "warn";
  return "pass";
}

function computeVerdict(findings: HmaFinding[]): string {
  const critical = findings.filter(
    (f) => !f.passed && f.severity === "critical"
  ).length;
  const high = findings.filter(
    (f) => !f.passed && f.severity === "high"
  ).length;
  return verdictFromCounts(critical, high);
}

// ---------------------------------------------------------------------------
// Queue a scan result (delegates to @opena2a/contribute)
// ---------------------------------------------------------------------------

type ScanSummary = NonNullable<SharedContributionEvent["scanSummary"]>;

/**
 * A scan's summary: check counts by severity, score and verdict, with no
 * file paths or descriptions. The scanner's findings list only the checks
 * that failed, so the passed count is read from its report, and the score
 * is the scanner's, out of 100, as the terminal shows it.
 */
function summarize(scanResult: ScanResult): ScanSummary {
  const { findings, score, maxScore, checksPassed } = scanResult.scan;
  const failed = findings.filter((f) => !f.passed);
  const passed = checksPassed ?? findings.filter((f) => f.passed).length;
  return {
    totalChecks: passed + failed.length,
    passed,
    critical: failed.filter((f) => f.severity === "critical").length,
    high: failed.filter((f) => f.severity === "high").length,
    medium: failed.filter((f) => f.severity === "medium").length,
    low: failed.filter((f) => f.severity === "low").length,
    score: maxScore > 0 ? Math.round((score / maxScore) * 100) : score,
    verdict: computeVerdict(findings),
    durationMs: 0,
  };
}

/** A scan's summary as the scan_result event the contribute library queues. */
function scanResultEvent(
  packageName: string,
  scanResult: ScanResult,
  ecosystem: "npm" | "pypi" | "github",
): SharedContributionEvent {
  return {
    type: "scan_result",
    tool: "ai-trust",
    toolVersion: VERSION,
    timestamp: new Date().toISOString(),
    package: { name: packageName, version: scanResult.packageVersion, ecosystem },
    scanSummary: summarize(scanResult),
  };
}

/**
 * Queue a scan's summary in the contribute library's queue, for flushQueue
 * to send. Nothing is queued unless contribution is saved as on. Never
 * throws.
 *
 * The summary goes in with the library's queueEvent, not
 * contribute.scanResult, which also sends the queue on its own whenever it
 * holds 10 or more events, to https://api.oa2a.org when it is passed no
 * registryUrl. ai-trust sends the queue only with flushQueue, and
 * submitContribution, the one caller of both, queues and flushes only in a
 * run that uses the default registry.
 */
export function queueScanResult(
  packageName: string,
  scanResult: ScanResult,
  ecosystem: "npm" | "pypi" | "github" = "npm",
): void {
  if (!isContributeEnabled()) return;
  try {
    queueEvent(scanResultEvent(packageName, scanResult, ecosystem));
  } catch {
    // Non-fatal: contribution should never crash the scan
  }
}

const SCAN_PING_TIMEOUT_MS = 5000;

// Scan pings sent and not yet answered. The process exit waits for them
// (scanPingsSettled), so the exit cap in index.ts does not end a ping the
// registry is still answering.
const pendingScanPings = new Set<Promise<void>>();

/**
 * Send an anonymous scan ping to the registry.
 *
 * This is separate from the full contribution flow (no findings, no file
 * paths, no contributor identity -- just package name, verdict and
 * score), but it carries the SAME consent requirement. Package name +
 * verdict is scan-result data under the two-bucket telemetry policy:
 * it names what the user scanned, so it is Bucket 2 (opt-in), not
 * Bucket 1 (invocation telemetry, no package names, default-on).
 * Callers MUST gate this on the `send` of decideContribution(), the same
 * decision used for submitContribution -- do not call it unconditionally.
 */
export function sendScanPing(
  packageName: string,
  verdict: string,
  score: number,
  registryUrl = "https://api.oa2a.org",
  ecosystem: "npm" | "pypi" | "github" = "npm"
): void {
  const url = `${registryUrl}/api/v1/contribute`;
  const body = JSON.stringify({
    contributorToken: "anonymous",
    events: [
      {
        type: "scan_ping",
        tool: "ai-trust",
        toolVersion: VERSION,
        timestamp: new Date().toISOString(),
        package: { name: packageName, ecosystem },
        scanSummary: {
          totalChecks: 0,
          passed: 0,
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
          score,
          verdict,
          durationMs: 0,
        },
      },
    ],
    submittedAt: new Date().toISOString(),
  });

  // Not awaited by the command: never block the user, never crash. The
  // promise is tracked so the process exit can wait for the answer.
  const ping: Promise<void> = fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": `ai-trust/${VERSION}`,
    },
    body,
    signal: AbortSignal.timeout(SCAN_PING_TIMEOUT_MS),
  }).then(
    async (res) => {
      // The answer's body is not read; release the connection.
      await res.body?.cancel().catch(() => undefined);
    },
    () => {
      // Silently ignore — telemetry must never affect UX
    },
  );
  pendingScanPings.add(ping);
  void ping.then(() => pendingScanPings.delete(ping));
}

/**
 * Resolves once every scan ping sent so far has been answered or has failed.
 * A ping aborts itself after SCAN_PING_TIMEOUT_MS, which bounds the wait.
 * Never rejects.
 */
export async function scanPingsSettled(): Promise<void> {
  await Promise.all(pendingScanPings);
}

/**
 * Flush queued events to the OpenA2A Registry.
 * Returns true if submission succeeded (or queue was empty).
 * Delegates to @opena2a/contribute.
 */
export async function flushQueue(
  registryUrl?: string,
  verbose?: boolean
): Promise<boolean> {
  return contribute.flush(registryUrl, verbose);
}

const SIGNING_KEY_ENV = "AI_TRUST_CI_SIGNING_KEY";

/** The line a run with the signing key set prints when its registry is not the default one. */
export const UNSIGNED_NOTICE =
  `Scans are sent unsigned: the registry of this run is not the default one (${DEFAULT_REGISTRY_URL}), and ${SIGNING_KEY_ENV} signs scans only for the default registry.`;

let unsignedNoted = false;

/**
 * Print UNSIGNED_NOTICE on stderr, dim, the first time it is called in a
 * process where the signing key variable is set. The line names the
 * variable and never its value. Never throws.
 */
function noteUnsignedOnce(): void {
  if (unsignedNoted) return;
  try {
    const key = process.env[SIGNING_KEY_ENV];
    if (key === undefined || key === "") return;
    unsignedNoted = true;
    console.error(chalk.dim(UNSIGNED_NOTICE));
  } catch {
    // Non-fatal: contribution should never crash the scan
  }
}

/**
 * Share scans the user consented to share: send each scan's summary, then
 * send each scan's per-check results to the registry's publish endpoint.
 * Never throws.
 *
 * With the default registry (isDefaultRegistry(registryUrl) is true) and
 * contribution saved as on, the summaries are queued and the flush sends
 * the queue in one batch to registryUrl, with the contributor token. Without
 * a saved on (a scan shared with --contribute) nothing is queued, so the
 * summaries go at once, in one batch under the word "anonymous" as the scan
 * ping is, and a batch the registry does not accept is not kept; the flush
 * still sends what earlier runs left queued. The per-check results are
 * signed as source=ci when AI_TRUST_CI_SIGNING_KEY is set. Nothing is
 * printed.
 *
 * With any other registry the run shares its own scans and nothing more.
 * Whatever the saved choice is, the summaries go at once, in one batch under
 * the word "anonymous", and a batch the registry does not accept is not kept.
 * Nothing is added to the queue and the queue is not flushed: it is the
 * contribute library's file, shared with the other OpenA2A tools, and what
 * it holds stays there for a run that uses the default registry. The
 * per-check results are sent unsigned, as a run without the signing key
 * sends them; when the key is set, one dim line on stderr says so, once per
 * run.
 */
export async function submitContribution(
  scans: { name: string; scanResult: ScanResult }[],
  registryUrl: string,
  opts: { ecosystem: "npm" | "pypi"; type?: string }
): Promise<void> {
  const defaultRegistry = isDefaultRegistry(registryUrl);

  try {
    if (defaultRegistry && isContributeEnabled()) {
      for (const { name, scanResult } of scans) {
        queueScanResult(name, scanResult, opts.ecosystem);
      }
    } else {
      await submitBatch(
        {
          contributorToken: "anonymous",
          events: scans.map(({ name, scanResult }) => scanResultEvent(name, scanResult, opts.ecosystem)),
          submittedAt: new Date().toISOString(),
        },
        registryUrl,
      );
    }
    if (defaultRegistry) await flushQueue(registryUrl);
  } catch {
    // Non-fatal: contribution should never crash the scan
  }

  if (!defaultRegistry && scans.length > 0) noteUnsignedOnce();

  // Per-check results via the unified endpoint, for evidence correlation and
  // consensus. ai-trust is NOT first_party_scanner: only a run in our own CI
  // (AI_TRUST_CI_SIGNING_KEY set) against the default registry self-tags
  // source=ci; a user's run, with no key, and any run against another
  // registry are sent as community.
  for (const { name, scanResult } of scans) {
    try {
      const client = createRegistryClient({
        baseUrl: registryUrl,
        userAgent: `ai-trust/${VERSION}`,
      });
      const signer = defaultRegistry
        ? firstPartySignerFromEnv({
            keyEnv: SIGNING_KEY_ENV,
            source: "ci",
          })
        : undefined;
      await client.publishScan(
        buildScanSubmission(name, scanResult, {
          toolVersion: VERSION,
          type: opts.type,
          ecosystem: opts.ecosystem,
        }),
        signer,
      );
    } catch {
      // Non-fatal: contribution should never crash the scan
    }
  }
}

// ---------------------------------------------------------------------------
// Legacy API (kept for backward compatibility with existing callers/tests)
// ---------------------------------------------------------------------------

/**
 * Build an anonymized contribution payload from scan findings.
 *
 * @deprecated Use queueScanResult() + flushQueue() instead. Kept for
 * backward compatibility. The per-finding payload format is superseded
 * by the summary-based ContributionEvent format.
 */
export function buildContributionPayload(
  packageName: string,
  findings: HmaFinding[],
  ecosystem: ContributionPayload["ecosystem"] = "npm"
): ContributionPayload {
  const contributionFindings: ContributionFinding[] = findings.map((f) => ({
    checkId: f.checkId,
    result: f.passed ? ("pass" as const) : ("fail" as const),
    severity: f.severity,
  }));

  return {
    contributorToken: getContributorToken(),
    packageName,
    packageVersion: "",
    ecosystem,
    scanTimestamp: new Date().toISOString(),
    findings: contributionFindings,
    aiTrustVersion: VERSION,
    osType: resolveOsType(),
  };
}
