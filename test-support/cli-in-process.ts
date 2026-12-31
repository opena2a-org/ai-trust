/**
 * Runs the built CLI (dist/index.js) inside the test worker instead of as a
 * child process, and gives back what a child run gives: stdout, stderr and
 * the exit status.
 *
 * The entry point is a script, so each run loads it afresh with the state a
 * new process would start from: its own argv and environment (the whole of
 * it, as `spawnSync`'s `env`), no exit code, color off as on a pipe, and the
 * working directory when one is given. What the script writes to
 * process.stdout, process.stderr and the console is collected, and
 * process.exit ends the run with its code instead of ending the worker. All
 * of it is put back when the run ends. Runs in one worker go one at a time.
 *
 * For tests that read the output or the exit code of a command that neither
 * scans nor sends anything: help, --version, `telemetry` and `config`. What a
 * test says about the process itself (a signal, a kill, a temporary folder
 * after a signal, the wait for a request in flight before the exit, stdin or
 * a terminal) needs a real child process, and each command keeps at least
 * one test that starts one.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import chalk from "chalk";
import { vi } from "vitest";

const CLI_PATH = resolve(__dirname, "../dist/index.js");

export interface InProcessOptions {
  /** The whole environment of the run, as `env` of spawnSync. Default: this process's. */
  env?: NodeJS.ProcessEnv;
  /** The working directory of the run. Default: this process's. */
  cwd?: string;
}

export interface InProcessResult {
  stdout: string;
  stderr: string;
  status: number;
}

/** Thrown in place of ending the process. */
class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

const CONSOLE_STDOUT = ["log", "info", "debug"] as const;
const CONSOLE_STDERR = ["error", "warn"] as const;
const NO_PROXY_VARIABLES = ["NO_PROXY", "no_proxy"];
const WATCHED_EVENTS = ["SIGINT", "SIGTERM", "SIGHUP", "exit", "beforeExit", "uncaughtException"];

let last: Promise<unknown> = Promise.resolve();

export function runCliInProcess(args: string[], options: InProcessOptions = {}): Promise<InProcessResult> {
  const run = last.then(
    () => runOne(args, options),
    () => runOne(args, options),
  );
  last = run;
  return run;
}

function runOne(args: string[], options: InProcessOptions): Promise<InProcessResult> {
  const env = options.env ?? { ...process.env };
  if (env.FORCE_COLOR !== undefined || args.some((a) => /^--color(=|$)/.test(a))) {
    // chalk settles its color level from these when the process starts.
    throw new Error("a run that forces color needs a child process");
  }

  return new Promise<InProcessResult>((done) => {
    let stdout = "";
    let stderr = "";
    let status: number | undefined;
    let finished = false;
    let inExitTimer = false;

    // --- what the run changes, as it was before -------------------------
    const saved = {
      argv: process.argv,
      env: { ...process.env },
      cwd: process.cwd(),
      exitCode: process.exitCode,
      exit: process.exit,
      chalkLevel: chalk.level,
      stdoutWrite: process.stdout.write,
      stderrWrite: process.stderr.write,
      setTimeout: globalThis.setTimeout,
      fetch: globalThis.fetch,
      console: Object.fromEntries(
        [...CONSOLE_STDOUT, ...CONSOLE_STDERR].map((name) => [name, console[name]]),
      ) as Record<string, (...a: unknown[]) => void>,
      rejectionListeners: process.listeners("unhandledRejection"),
      listeners: new Map(WATCHED_EVENTS.map((event) => [event, new Set(process.listeners(event as "exit"))])),
    };
    const exitTimers: NodeJS.Timeout[] = [];

    const finish = (code: number): void => {
      if (finished) return;
      finished = true;
      for (const timer of exitTimers) clearTimeout(timer);
      process.argv = saved.argv;
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, saved.env);
      process.chdir(saved.cwd);
      process.exitCode = saved.exitCode;
      process.exit = saved.exit;
      chalk.level = saved.chalkLevel;
      process.stdout.write = saved.stdoutWrite;
      process.stderr.write = saved.stderrWrite;
      globalThis.setTimeout = saved.setTimeout;
      globalThis.fetch = saved.fetch;
      Object.assign(console, saved.console);
      process.removeAllListeners("unhandledRejection");
      for (const listener of saved.rejectionListeners) process.on("unhandledRejection", listener);
      for (const [event, before] of saved.listeners) {
        for (const listener of process.listeners(event as "exit")) {
          if (!before.has(listener)) process.removeListener(event, listener);
        }
      }
      done({ stdout, stderr, status: status ?? code });
    };

    // --- the state a new process starts from ----------------------------
    process.argv = [process.execPath, CLI_PATH, ...args];
    for (const key of Object.keys(process.env)) delete process.env[key];
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) process.env[key] = value;
    }
    // Whether requests go through a proxy was settled when this worker
    // started (NODE_USE_ENV_PROXY), and the hosts left out of it are read from
    // the environment at each request: the worker's own list stays, so a
    // request to a loopback server is as direct here as from a child process
    // started without proxy variables.
    for (const key of NO_PROXY_VARIABLES) {
      if (saved.env[key] !== undefined && process.env[key] === undefined) process.env[key] = saved.env[key];
    }
    if (options.cwd !== undefined) process.chdir(options.cwd);
    process.exitCode = undefined;
    chalk.level = 0;

    // Nothing a process writes after process.exit is seen, so nothing is
    // collected after it either.
    const collect = (to: "stdout" | "stderr") =>
      function write(chunk: unknown, encoding?: unknown, callback?: unknown): boolean {
        if (status === undefined && !finished) {
          const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
          if (to === "stdout") stdout += text;
          else stderr += text;
        }
        const cb = typeof encoding === "function" ? encoding : callback;
        if (typeof cb === "function") queueMicrotask(() => (cb as () => void)());
        return true;
      };
    process.stdout.write = collect("stdout") as typeof process.stdout.write;
    process.stderr.write = collect("stderr") as typeof process.stderr.write;
    for (const name of CONSOLE_STDOUT) console[name] = (...a: unknown[]) => void process.stdout.write(`${format(...a)}\n`);
    for (const name of CONSOLE_STDERR) console[name] = (...a: unknown[]) => void process.stderr.write(`${format(...a)}\n`);

    process.exit = ((code?: number | string | null) => {
      if (status === undefined) {
        const given = code ?? process.exitCode ?? 0;
        status = typeof given === "string" ? Number.parseInt(given, 10) : given;
        // A process that has exited sends nothing more.
        globalThis.fetch = () => Promise.reject(new Error("the process has exited"));
      }
      if (inExitTimer) finish(status);
      throw new ExitSignal(status);
    }) as typeof process.exit;

    // The entry point ends a finished command with an unref'd timer that
    // calls process.exit: a real process with nothing left to do exits
    // before it fires. Here that timer fires at once, and ends the run.
    globalThis.setTimeout = ((fn: (...a: unknown[]) => void, delay?: number, ...rest: unknown[]) => {
      if (typeof fn !== "function" || !fn.toString().includes("process.exit(")) {
        return saved.setTimeout(fn, delay, ...rest);
      }
      const timer = saved.setTimeout(() => {
        inExitTimer = true;
        try {
          fn(...rest);
        } catch (err) {
          if (!(err instanceof ExitSignal)) throw err;
        } finally {
          inExitTimer = false;
        }
      }, 0);
      exitTimers.push(timer);
      return timer;
    }) as typeof globalThis.setTimeout;

    // process.exit inside the entry point's async body rejects that body's
    // promise, which nothing awaits: the rejection is the end of the run. Any
    // other rejection nothing handles ends a process with its stack and 1.
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", (reason) => {
      if (!(reason instanceof ExitSignal)) {
        if (status === undefined) stderr += `${reason instanceof Error ? reason.stack : String(reason)}\n`;
        status ??= 1;
      }
      finish(status ?? 0);
    });

    vi.resetModules();
    import(/* @vite-ignore */ pathToFileURL(CLI_PATH).href).catch((err: unknown) => {
      if (!(err instanceof ExitSignal)) {
        if (status === undefined) stderr += `${err instanceof Error ? err.stack : String(err)}\n`;
        status ??= 1;
      }
      finish(status ?? 0);
    });
  });
}
