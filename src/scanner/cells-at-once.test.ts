/**
 * How many cells src/scanner/hma-saved-state.test.ts runs at once:
 * VITEST_MAX_WORKERS, then LICATION_RUN_CORES, then the machine's cores or 8,
 * whichever is less; never under 2 and never over the machine's cores.
 */
import { describe, it, expect } from "vitest";
import { availableParallelism } from "node:os";
import { cellsAtOnce } from "./cells-at-once.mjs";

describe("cellsAtOnce", () => {
  it("is VITEST_MAX_WORKERS when it is set", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4" }, 30)).toBe(4);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "12" }, 30)).toBe(12);
  });

  it("is LICATION_RUN_CORES when it is set and VITEST_MAX_WORKERS is not", () => {
    expect(cellsAtOnce({ LICATION_RUN_CORES: "4" }, 30)).toBe(4);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "12" }, 30)).toBe(12);
  });

  it("is VITEST_MAX_WORKERS when both are set", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4", LICATION_RUN_CORES: "12" }, 30)).toBe(4);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "12", LICATION_RUN_CORES: "4" }, 30)).toBe(12);
  });

  it("is the machine's cores or 8, whichever is less, when neither is set", () => {
    expect(cellsAtOnce({}, 30)).toBe(8);
    expect(cellsAtOnce({}, 8)).toBe(8);
    expect(cellsAtOnce({}, 6)).toBe(6);
  });

  it.each(["", " ", "half", "50%", "4.5", "-3", "+4", "4e0", "0x4", "NaN", "Infinity"])(
    "passes over the value %j, which is no whole number",
    (value) => {
      // Alone: as if neither were set.
      expect(cellsAtOnce({ VITEST_MAX_WORKERS: value }, 30)).toBe(8);
      expect(cellsAtOnce({ LICATION_RUN_CORES: value }, 30)).toBe(8);
      // With the other variable set: the other one.
      expect(cellsAtOnce({ VITEST_MAX_WORKERS: value, LICATION_RUN_CORES: "4" }, 30)).toBe(4);
      expect(cellsAtOnce({ VITEST_MAX_WORKERS: "4", LICATION_RUN_CORES: value }, 30)).toBe(4);
    },
  );

  it.each(["0", "00"])("passes over the value %j, which is not above 0", (value) => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: value }, 30)).toBe(8);
    expect(cellsAtOnce({ LICATION_RUN_CORES: value }, 30)).toBe(8);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: value, LICATION_RUN_CORES: "4" }, 30)).toBe(4);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: value, LICATION_RUN_CORES: value }, 30)).toBe(8);
  });

  it("reads a whole number with spaces around it or zeros before it", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: " 4 " }, 30)).toBe(4);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "04" }, 30)).toBe(4);
  });

  it("is never over the machine's cores", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "64" }, 30)).toBe(30);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "64" }, 30)).toBe(30);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "31" }, 30)).toBe(30);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "99999999999999999999999" }, 30)).toBe(30);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "8" }, 4)).toBe(4);
    expect(cellsAtOnce({}, 4)).toBe(4);
  });

  it("is never under 2", () => {
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "1" }, 30)).toBe(2);
    expect(cellsAtOnce({ LICATION_RUN_CORES: "1" }, 30)).toBe(2);
    // One core: 2, as the cells were run before.
    expect(cellsAtOnce({}, 1)).toBe(2);
    expect(cellsAtOnce({ VITEST_MAX_WORKERS: "8" }, 1)).toBe(2);
  });

  it("reads the environment of the run and the machine's cores when given neither", () => {
    const saved = {
      VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS,
      LICATION_RUN_CORES: process.env.LICATION_RUN_CORES,
    };
    const cores = availableParallelism();
    try {
      delete process.env.VITEST_MAX_WORKERS;
      delete process.env.LICATION_RUN_CORES;
      expect(cellsAtOnce()).toBe(Math.max(2, Math.min(cores, 8)));
      process.env.LICATION_RUN_CORES = "3";
      expect(cellsAtOnce()).toBe(Math.max(2, Math.min(cores, 3)));
      process.env.VITEST_MAX_WORKERS = "2";
      expect(cellsAtOnce()).toBe(2);
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
