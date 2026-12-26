/**
 * How many cells at once a test that starts programs runs
 * (src/scanner/cells-at-once.mjs): the pool size the run was given, then the
 * share of cores the machine told it, then the machine's cores or 8.
 */
import { describe, it, expect } from "vitest";
import { availableParallelism } from "node:os";
import { cellsAtOnce } from "./cells-at-once.mjs";

/** A build machine's cores in these tests, unless a test names another count. */
const CORES = 30;

describe("cellsAtOnce", () => {
  it("VITEST_MAX_WORKERS set: that many", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4" }, CORES)).toBe(4);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "12" }, CORES)).toBe(12);
  });

  it("LICATION_RUN_CORES set: that many", () => {
    expect(cellsAtOnce({ LICATION_RUN_CORES: "6" }, CORES)).toBe(6);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "16" }, CORES)).toBe(16);
  });

  it("both set: VITEST_MAX_WORKERS", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4", LICATION_RUN_CORES: "16" }, CORES)).toBe(4);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "16", LICATION_RUN_CORES: "4" }, CORES)).toBe(16);
  });

  it("neither set: the machine's cores or 8, whichever is less", () => {
    expect(cellsAtOnce({}, CORES)).toBe(8);
    expect(cellsAtOnce({}, 8)).toBe(8);
    expect(cellsAtOnce({}, 6)).toBe(6);
    expect(cellsAtOnce({}, 2)).toBe(2);
  });

  it.each(["", " ", "many", "50%", "4.5", "4 cores", "-4", "+4", "1e1", "0x10", "NaN", "Infinity"])(
    "a value that is no whole number (%j) is passed over",
    (value) => {
      // Alone, as if neither were set.
      expect(cellsAtOnce({ VITEST_MAX_WORKERS: value }, CORES)).toBe(8);
      expect(cellsAtOnce({ LICATION_RUN_CORES: value }, CORES)).toBe(8);
      // With the other variable set, the other one is read.
      expect(cellsAtOnce({ VITEST_MAX_WORKERS: value, LICATION_RUN_CORES: "6" }, CORES)).toBe(6);
      expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4", LICATION_RUN_CORES: value }, CORES)).toBe(4);
    },
  );

  it("0 is passed over", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "0" }, CORES)).toBe(8);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "0" }, CORES)).toBe(8);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "0", LICATION_RUN_CORES: "6" }, CORES)).toBe(6);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "00", LICATION_RUN_CORES: "0" }, CORES)).toBe(8);
  });

  it("a whole number with spaces around it or zeros before it is read", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: " 4 " }, CORES)).toBe(4);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "06" }, CORES)).toBe(6);
  });

  it("a value over the machine's cores: the machine's cores", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "64" }, CORES)).toBe(30);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "31" }, CORES)).toBe(30);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "8" }, 4)).toBe(4);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "999999999999999999999999" }, CORES)).toBe(30);
  });

  it("never under 2", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "1" }, CORES)).toBe(2);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "1" }, CORES)).toBe(2);
    // One core: the floor wins over the machine's cores.
    expect(cellsAtOnce({}, 1)).toBe(2);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4" }, 1)).toBe(2);
  });

  it("left out, the environment and the cores are the process's and the machine's own", () => {
    const cores = availableParallelism();
    const own = cellsAtOnce();
    expect(own).toBe(cellsAtOnce(process.env, cores));
    expect(own).toBeGreaterThanOrEqual(2);
    expect(own).toBeLessThanOrEqual(Math.max(2, cores));
  });
});
