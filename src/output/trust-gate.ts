/**
 * The trust gate of `audit` and `batch`: the dependencies that make the
 * command exit 2. The exit code and the Summary of the text output are both
 * read from it, so the text cannot say the dependencies pass while the
 * command fails.
 */

import type { TrustAnswer } from "@opena2a/registry-client";
import type { BatchAnswer } from "./formatter.js";
import { sanitizeRegistryValue } from "./sanitize.js";

export interface TrustGate {
  /** True when no dependency fails the gate: the command exits 0. */
  passed: boolean;
  /** Dependencies the registry does not have and no local scan found. */
  notFound: TrustAnswer[];
  /** Dependencies found below the minimum trust level. */
  belowThreshold: TrustAnswer[];
  /**
   * Dependencies found at or above the minimum trust level whose verdict is
   * blocked or warning: `check` exits 2 for each of them.
   */
  flagged: TrustAnswer[];
  /**
   * Dependencies `batch --type` excluded: the registry has them under
   * another type. Neither list above counts them.
   */
  excludedByType: TrustAnswer[];
}

/**
 * True for a verdict that is a policy signal: blocked or warning, under any
 * of the names the registry and the scanner give them. `check` exits 2 for
 * such a verdict, and `audit` and `batch` fail their gate on it, at every
 * `--min-trust`.
 */
export function isPolicyVerdict(verdict: unknown): boolean {
  return (
    verdict === "blocked" ||
    verdict === "warning" ||
    verdict === "warnings" ||
    verdict === "failed"
  );
}

/**
 * The dependencies of a batch answer that fail the gate, of every tier: a
 * library below `--min-trust` fails it too, as `check` exits 2 for a library
 * the registry flags as blocked or warning, and so does a package
 * `batch --type` excluded. A dependency whose verdict is blocked or warning
 * fails it at every `--min-trust`, 0 included, as it fails `check`: a trust
 * level at or above the minimum does not pass it. The answers are read after
 * their control characters are removed, as the text output reads them.
 */
export function trustGate(results: readonly TrustAnswer[], minTrust: number): TrustGate {
  const answers = sanitizeRegistryValue([...results]);
  const isExcluded = (r: TrustAnswer): boolean => (r as BatchAnswer).excludedByType === true;
  const excludedByType = answers.filter(isExcluded);
  const ofType = answers.filter((r) => !isExcluded(r));
  const notFound = ofType.filter((r) => !r.found);
  const belowThreshold = ofType.filter((r) => r.found && r.trustLevel < minTrust);
  const flagged = ofType.filter(
    (r) => r.found && !(r.trustLevel < minTrust) && isPolicyVerdict(r.verdict),
  );
  return {
    passed:
      notFound.length === 0 &&
      belowThreshold.length === 0 &&
      flagged.length === 0 &&
      excludedByType.length === 0,
    notFound,
    belowThreshold,
    flagged,
    excludedByType,
  };
}
