import { defineConfig } from "vitest/config";
import { toldOrDefaultCores } from "./test-support/run-cores.ts";

// The size of the worker pool:
//   1. VITEST_MAX_WORKERS, when set, wins: vitest reads it itself, so no
//      maxWorkers is given here.
//   2. Otherwise LICATION_RUN_CORES, when it is a whole number above 0: an
//      environment variable a build machine may set to say how many cores a
//      run may use.
//   3. Otherwise the machine's available cores, capped at 8.
// The rule lives in test-support/run-cores.ts, which the test files that start
// several programs at once read as well.
const maxWorkers =
  process.env.VITEST_MAX_WORKERS ? {} : { maxWorkers: toldOrDefaultCores() };

export default defineConfig({
  test: {
    globals: false,
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    ...maxWorkers,
    coverage: {
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
    },
  },
});
