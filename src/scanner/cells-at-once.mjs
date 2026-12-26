/**
 * How many cells a test that starts programs may run at once.
 *
 * A test that fans out by the machine's cores takes the whole machine however
 * small a share its run was given. This answers with the share the run was
 * told instead, from the first of these that is a whole number above 0:
 *   - VITEST_MAX_WORKERS, the pool size the test run was given;
 *   - LICATION_RUN_CORES, the cores a build machine says a run may use.
 * With neither, the machine's cores or 8, whichever is less. The answer is
 * never over the machine's cores and never under 2; on a machine with one
 * core the floor of 2 wins.
 *
 * A JavaScript module, not TypeScript: tsc builds every .ts file under src
 * that is not a test into dist, and this is no part of the package.
 */
import { availableParallelism } from "node:os";

/** The variables read, in the order they are read. */
export const CELLS_AT_ONCE_VARIABLES = ["VITEST_MAX_WORKERS", "LICATION_RUN_CORES"];

/** With neither variable set, no more than this many cells at once. */
export const CELLS_AT_ONCE_DEFAULT = 8;

/**
 * @param {string | undefined} value
 * @returns {number | undefined} the value when it is a whole number above 0
 */
function wholeNumberAboveZero(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return undefined;
  const n = Number(value.trim());
  return n > 0 ? n : undefined;
}

/**
 * @param {Record<string, string | undefined>} [env] the environment read; the process's own when left out
 * @param {number} [cores] the machine's cores; os.availableParallelism() when left out
 * @returns {number} how many cells to run at once
 */
export function cellsAtOnce(env = process.env, cores = availableParallelism()) {
  let told;
  for (const name of CELLS_AT_ONCE_VARIABLES) {
    told = wholeNumberAboveZero(env[name]);
    if (told !== undefined) break;
  }
  return Math.max(2, Math.min(cores, told ?? CELLS_AT_ONCE_DEFAULT));
}
