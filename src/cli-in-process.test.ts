/**
 * A run of the built CLI inside the test worker (test-support/cli-in-process.ts)
 * gives what a child process gives: the same stdout, stderr and exit status,
 * for the same arguments and environment. One case per way a run ends: the
 * help's own exit, the bare command, --version, a command that finishes, a
 * usage error a command reports, and one Commander reports.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCliInProcess } from "../test-support/cli-in-process";

const CLI_PATH = resolve(__dirname, "../dist/index.js");

let scratch: string;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "ai-trust-in-process-"));
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function env(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: scratch,
    XDG_CONFIG_HOME: join(scratch, "config"),
    OPENA2A_HOME: join(scratch, "opena2a"),
    NO_COLOR: "1",
    CI: "true",
    OPENA2A_TELEMETRY: "off",
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

describe("the built CLI run inside the test worker", { timeout: 30000 }, () => {
  it.each([
    { line: "--help", status: 0 },
    { line: "", status: 0 },
    { line: "--version", status: 0 },
    { line: "check --help", status: 0 },
    { line: "telemetry status", status: 0 },
    { line: "config contribute status", status: 0 },
    { line: "telemetry bogus", status: 1 },
    { line: "--json check pip: --no-scan", status: 1 },
    { line: "--registry-url notaurl batch x", status: 1 },
    { line: "check", status: 1 },
    { line: "no-such-command", status: 1 },
  ])("prints and exits as a child process does: ai-trust $line", async ({ line, status }) => {
    expect(existsSync(CLI_PATH), "run npm run build first").toBe(true);
    const args = line.split(" ").filter(Boolean);
    const child = spawnSync(process.execPath, [CLI_PATH, ...args], {
      cwd: scratch,
      env: env(),
      encoding: "utf8",
      timeout: 20000,
    });
    const here = await runCliInProcess(args, { cwd: scratch, env: env() });

    expect(child.status).toBe(status);
    expect(here).toEqual({ stdout: child.stdout, stderr: child.stderr, status: child.status });
  });

  it("puts the worker's arguments, environment, directory and exit code back", async () => {
    const before = {
      argv: [...process.argv],
      env: { ...process.env },
      cwd: process.cwd(),
      exitCode: process.exitCode,
    };
    await runCliInProcess(["telemetry", "bogus"], { cwd: scratch, env: env() });
    expect({
      argv: [...process.argv],
      env: { ...process.env },
      cwd: process.cwd(),
      exitCode: process.exitCode,
    }).toEqual(before);
  });

  it("refuses a run that forces color, which chalk reads when a process starts", async () => {
    await expect(runCliInProcess(["--help"], { env: { ...env(), FORCE_COLOR: "1" } })).rejects.toThrow(
      /child process/,
    );
  });
});
