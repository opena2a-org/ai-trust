/**
 * How many cores a test run may use.
 *
 * The rule, in order:
 *   1. VITEST_MAX_WORKERS, when set, wins.
 *   2. LICATION_RUN_CORES, when it is a whole number above 0: an environment
 *      variable a build machine may set to say how many cores a run may use.
 *   3. Otherwise the machine's available cores, capped at 8.
 *
 * vitest.config.ts sizes the worker pool with it, and a test file that starts
 * several programs at once inside one worker (src/commands/check-target-table.test.ts,
 * src/contribution-decision-table.test.ts, src/contribution-bodies.test.ts)
 * runs no more than this many at a time. src/scanner/hma-saved-state.test.ts reads the same two variables
 * through src/scanner/cells-at-once.mjs.
 */
import { availableParallelism } from "node:os";

const DEFAULT_CAP = 8;

/** A whole number above 0 written in digits only, or undefined. */
function wholeNumberAboveZero(value: string | undefined): number | undefined {
  if (value === undefined || !/^[0-9]+$/.test(value.trim())) return undefined;
  const n = Number.parseInt(value.trim(), 10);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** VITEST_MAX_WORKERS as vitest reads it: ignored when empty, else its leading whole number. */
function vitestMaxWorkers(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number.parseInt(value, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** The cores LICATION_RUN_CORES allows, or min(available cores, 8) without it. */
export function toldOrDefaultCores(
  env: NodeJS.ProcessEnv = process.env,
  available: number = availableParallelism(),
): number {
  return wholeNumberAboveZero(env.LICATION_RUN_CORES) ?? Math.max(1, Math.min(available, DEFAULT_CAP));
}

/** The cores this run may use, by the rule above. */
export function runCores(
  env: NodeJS.ProcessEnv = process.env,
  available: number = availableParallelism(),
): number {
  return vitestMaxWorkers(env.VITEST_MAX_WORKERS) ?? toldOrDefaultCores(env, available);
}
