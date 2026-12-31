/**
 * How many cores a test run may use (test-support/run-cores.ts): the rule
 * vitest.config.ts sizes the worker pool with, and the limit of the test
 * files that start several programs at once inside one worker.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runCores, toldOrDefaultCores } from "../test-support/run-cores";

const ROOT = resolve(__dirname, "..");

describe("the cores a test run may use", () => {
  it("VITEST_MAX_WORKERS wins over LICATION_RUN_CORES and the default", () => {
    expect(runCores({ VITEST_MAX_WORKERS: "3", LICATION_RUN_CORES: "5" }, 16)).toBe(3);
    expect(runCores({ VITEST_MAX_WORKERS: "12" }, 16)).toBe(12);
  });

  it("LICATION_RUN_CORES is used when VITEST_MAX_WORKERS is not set or is empty", () => {
    expect(runCores({ LICATION_RUN_CORES: "5" }, 16)).toBe(5);
    expect(runCores({ VITEST_MAX_WORKERS: "", LICATION_RUN_CORES: "5" }, 16)).toBe(5);
    // A build machine may allow more than the default cap.
    expect(runCores({ LICATION_RUN_CORES: "12" }, 16)).toBe(12);
    expect(toldOrDefaultCores({ LICATION_RUN_CORES: " 4 " }, 16)).toBe(4);
  });

  it.each(["0", "-2", "1.5", "four", "", "2e1", "0x4"])(
    "LICATION_RUN_CORES=%j is not a whole number above 0, so the default applies",
    (value) => {
      expect(runCores({ LICATION_RUN_CORES: value }, 16)).toBe(8);
      expect(runCores({ LICATION_RUN_CORES: value }, 4)).toBe(4);
    },
  );

  it("with neither variable, the machine's cores capped at 8", () => {
    expect(runCores({}, 30)).toBe(8);
    expect(runCores({}, 8)).toBe(8);
    expect(runCores({}, 4)).toBe(4);
    expect(runCores({}, 1)).toBe(1);
  });

  it("vitest.config.ts gives vitest no pool size when VITEST_MAX_WORKERS is set, and this rule's otherwise", () => {
    const config = readFileSync(resolve(ROOT, "vitest.config.ts"), "utf8");
    expect(config).toContain(
      "process.env.VITEST_MAX_WORKERS ? {} : { maxWorkers: toldOrDefaultCores() }",
    );
  });

  it("no test file sizes a pool of its own from the machine's cores", () => {
    // hma-saved-state reads the same two variables through
    // src/scanner/cells-at-once.mjs, which keeps it to at least 2 cells and
    // at most the machine's cores; the two tables and the test of the shared
    // bodies read this rule.
    for (const [file, rule] of [
      ["src/scanner/hma-saved-state.test.ts", "cellsAtOnce()"],
      ["src/commands/check-target-table.test.ts", "runCores()"],
      ["src/contribution-decision-table.test.ts", "runCores()"],
      ["src/contribution-bodies.test.ts", "runCores()"],
    ]) {
      const text = readFileSync(resolve(ROOT, file), "utf8");
      expect(text, file).not.toContain("availableParallelism");
      expect(text, file).toContain(rule);
    }
  });
});
