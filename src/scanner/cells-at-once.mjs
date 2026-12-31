/**
 * How many cells a test that fans out into process trees runs at a time.
 *
 * A cell of src/scanner/hma-saved-state.test.ts starts the built CLI and the
 * bundled scanner as a tree of processes, so the count of cells running at
 * once decides the load of the file. It follows the share the test run was
 * told, not the count of cores of the machine:
 *
 *   1. VITEST_MAX_WORKERS, the pool size of the test run;
 *   2. LICATION_RUN_CORES, which a build machine may set to say how many
 *      cores a run may use;
 *   3. with neither, the machine's cores or 8, whichever is less.
 *
 * A variable counts when it is a whole number above 0, written in digits;
 * any other value ("", "0", "half", "50%", "4.5", "-3") is passed over for
 * the next line of the list. The answer is never over the machine's cores
 * and never under 2; on a machine with one core it is 2.
 *
 * This is a .mjs file because tsc builds every .ts under src that is not a
 * test into dist, which is published, and this is used by tests only.
 */
import { availableParallelism } from "node:os";

/** With no variable set, at most this many cells at once. */
const DEFAULT_MOST = 8;

/**
 * @param {string | undefined} value
 * @returns {number | null} the whole number above 0 the value writes, or null
 */
function wholeAboveZero(value) {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n > 0 ? n : null;
}

/**
 * @param {Record<string, string | undefined>} [env] the environment of the run
 * @param {number} [cores] the machine's cores
 * @returns {number} how many cells to run at once
 */
export function cellsAtOnce(env = process.env, cores = availableParallelism()) {
  const told =
    wholeAboveZero(env.VITEST_MAX_WORKERS) ??
    wholeAboveZero(env.LICATION_RUN_CORES) ??
    Math.min(cores, DEFAULT_MOST);
  return Math.max(2, Math.min(told, cores));
}
