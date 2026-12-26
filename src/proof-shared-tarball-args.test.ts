/**
 * `npm run proof:shared-tarball -- <path-to-tarball>` proves this checkout
 * against one packed dependency. Its command line takes that one path and
 * nothing else, and every other reading is refused before anything is copied,
 * installed or run: a proof that ran on the wrong artifact, or on none, reads
 * the same as one that ran on the right one.
 *
 * The reading itself is `parseProofArgs` in
 * `scripts/lib/proof-tarball-args.mjs`, called here directly. The script,
 * `scripts/proof-shared-tarball.mjs`, ends in a bare `main();`, so it runs
 * here as a process. The `npm`, `git` and `tar` on its PATH are stubs that
 * print their arguments and exit 1: no run reaches the registry, and a run
 * that got as far as a command would print it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { USAGE, parseProofArgs } from "../scripts/lib/proof-tarball-args.mjs";

const SCRIPT = resolve(__dirname, "../scripts/proof-shared-tarball.mjs");
const STUB_CALLED = "stub called:";
const NOTHING_RAN = "Nothing was copied, installed or run. Not a pass.";

function problemsOf(argv: string[]): string[] {
  const parsed = parseProofArgs(argv) as { problems?: string[] };
  expect(parsed).toHaveProperty("problems");
  return parsed.problems ?? [];
}

describe("parseProofArgs", () => {
  it("takes one path ending in .tgz or .tar.gz, as given", () => {
    expect(parseProofArgs(["opena2a-shared-0.1.4.tgz"])).toEqual({ tarball: "opena2a-shared-0.1.4.tgz" });
    expect(parseProofArgs(["/tmp/pack/opena2a-shared-0.1.4.tar.gz"])).toEqual({
      tarball: "/tmp/pack/opena2a-shared-0.1.4.tar.gz",
    });
    expect(parseProofArgs(["../Pack Dir/shared.TGZ"])).toEqual({ tarball: "../Pack Dir/shared.TGZ" });
  });

  it("takes a tarball whose name begins with - when it is named as ./<name>", () => {
    expect(parseProofArgs(["./-shared-0.1.4.tgz"])).toEqual({ tarball: "./-shared-0.1.4.tgz" });
  });

  it("refuses a run with no arguments: it does not fall back to the registry's copy", () => {
    expect(problemsOf([])).toEqual(["no tarball was named"]);
  });

  it("reads --help and -h as a request for the usage text, wherever they stand", () => {
    expect(parseProofArgs(["--help"])).toEqual({ help: true });
    expect(parseProofArgs(["-h"])).toEqual({ help: true });
    expect(parseProofArgs(["shared.tgz", "--help"])).toEqual({ help: true });
    expect(parseProofArgs(["--no-such-flag", "-h"])).toEqual({ help: true });
  });

  it("refuses two tarballs and names both", () => {
    const problems = problemsOf(["a.tgz", "b.tgz"]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('2 tarballs were named ("a.tgz", "b.tgz")');
  });

  it("refuses an option it does not know, with or without a tarball beside it", () => {
    for (const argv of [["--target", "shared.tgz"], ["--target=shared.tgz"], ["shared.tgz", "--keep"], ["-x"]]) {
      const problems = problemsOf(argv);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(`unrecognised option ${JSON.stringify(argv.find((a) => a.startsWith("-")))}`);
    }
  });

  it("refuses a path that begins with - even when it ends in .tgz, and one after whitespace", () => {
    expect(problemsOf(["-shared.tgz"])[0]).toContain('unrecognised option "-shared.tgz"');
    expect(problemsOf([" -shared.tgz"])[0]).toContain('unrecognised option " -shared.tgz"');
  });

  it("refuses a path with whitespace before or after it, and says which end", () => {
    expect(problemsOf([" shared.tgz"])[0]).toContain('the path " shared.tgz" begins with whitespace');
    expect(problemsOf(["shared.tgz "])[0]).toContain('the path "shared.tgz " ends with whitespace');
    expect(problemsOf(["\tshared.tgz\n"])[0]).toContain("begins and ends with whitespace");
  });

  it("refuses an empty argument and one made of whitespace", () => {
    expect(problemsOf([""])).toEqual(['the argument "" is empty, so it names no tarball']);
    expect(problemsOf(["  "])).toEqual(['the argument "  " is empty, so it names no tarball']);
  });

  it("refuses a URL, a registry spec and a file that is not a tarball", () => {
    expect(problemsOf(["https://registry.npmjs.org/@opena2a/shared/-/shared-0.1.2.tgz"])[0]).toContain("is a URL");
    expect(problemsOf(["file:///tmp/shared.tgz"])[0]).toContain("is a URL");
    expect(problemsOf(["@opena2a/shared@0.1.4"])[0]).toContain("does not end in .tgz or .tar.gz");
    expect(problemsOf(["shared.zip"])[0]).toContain("does not end in .tgz or .tar.gz");
    expect(problemsOf(["shared.tgz.sha256"])[0]).toContain("does not end in .tgz or .tar.gz");
  });

  it("lists every problem of one command line, not only the first", () => {
    const problems = problemsOf(["--keep", "shared.zip", " a.tgz"]);
    expect(problems).toHaveLength(3);
  });

  it("names the npm script and the three exit statuses in its usage text", () => {
    expect(USAGE).toContain("npm run proof:shared-tarball -- <path-to-tarball>");
    expect(USAGE).toContain("0 the tarball is safe to resolve");
    expect(USAGE).toContain("2 the command line was not understood");
  });
});

let scratch: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "ai-trust-proof-args-")));
  for (const dir of ["bin", "home", "tmp", "packed"]) mkdirSync(join(scratch, dir));
  for (const tool of ["npm", "npx", "git", "tar"]) {
    const stub = join(scratch, "bin", tool);
    writeFileSync(stub, `#!/bin/sh\necho "${STUB_CALLED} ${tool} $*" >&2\nexit 1\n`);
    chmodSync(stub, 0o755);
  }
  writeFileSync(join(scratch, "packed", "not-a-tarball.txt"), "");
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function proof(args: string[]) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: scratch,
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: join(scratch, "bin"), HOME: join(scratch, "home"), TMPDIR: join(scratch, "tmp") },
  });
  return { stdout: res.stdout ?? "", stderr: res.stderr ?? "", status: res.status };
}

// The stubs are POSIX shell scripts.
describe.skipIf(process.platform === "win32")("proof:shared-tarball as a process", () => {
  it("is the script package.json runs as proof:shared-tarball", () => {
    const pkg = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["proof:shared-tarball"]).toBe("node scripts/proof-shared-tarball.mjs");
  });

  it("prints the usage text for --help and exits 0 without running a command", () => {
    const run = proof(["--help"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(USAGE);
    expect(run.stderr).toBe("");
  });

  it.each([
    [[], "no tarball was named"],
    [["a.tgz", "b.tgz"], "2 tarballs were named"],
    [["--target", "a.tgz"], 'unrecognised option "--target"'],
    [["packed/not-a-tarball.txt"], "does not end in .tgz or .tar.gz"],
    [["@opena2a/shared@0.1.4"], "does not end in .tgz or .tar.gz"],
  ] as [string[], string][])("exits 2 for %j before any command runs", (args, said) => {
    const run = proof(args);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("Proof FAILED");
    expect(run.stderr).toContain(said);
    expect(run.stderr).toContain(NOTHING_RAN);
    expect(run.stderr).toContain(USAGE);
    expect(run.stderr).not.toContain(STUB_CALLED);
    expect(run.stdout).not.toContain("RESULT:");
  });

  it("exits 2 for a tarball path that does not exist, naming the resolved path, before any command runs", () => {
    const run = proof(["missing/opena2a-shared-0.1.4.tgz"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(
      `the tarball ${join(scratch, "missing", "opena2a-shared-0.1.4.tgz")} is not a file on disk`,
    );
    expect(run.stderr).toContain(NOTHING_RAN);
    expect(run.stderr).not.toContain(STUB_CALLED);
    expect(run.stdout).not.toContain("RESULT:");
  });

  it("exits 2 for a directory named like a tarball", () => {
    mkdirSync(join(scratch, "packed", "dir.tgz"));
    const run = proof(["packed/dir.tgz"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(`the tarball ${join(scratch, "packed", "dir.tgz")} is not a file on disk`);
    expect(run.stderr).not.toContain(STUB_CALLED);
  });
});
