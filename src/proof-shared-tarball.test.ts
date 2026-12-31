/**
 * `npm run proof:shared-tarball -- <path-to-tarball>` reads its arguments and
 * the tarball before it starts anything: the stand-in registry, the clone, the
 * installs. An argument it cannot use, or a file that is not a tarball
 * `npm pack` wrote, ends the run with exit 2, the reason and the usage on
 * stderr, and no result line: a run that measured nothing must not read as a
 * proof, in either direction.
 *
 * The process tests run the script with stub `npm` and `git` first on PATH.
 * Each stub prints a marker and exits 1, so no run reaches the registry or
 * clones anything, and a run that got as far as calling one says so.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectTarball, parseArgs, withTarballVersion } from "../scripts/proof-shared-tarball.mjs";

const ROOT = resolve(__dirname, "..");
const SCRIPT = resolve(ROOT, "scripts/proof-shared-tarball.mjs");
const STUB_CALLED = "stub called:";

let scratch: string;
let good: string;

/** Writes `<name>` under scratch as a gzipped tar of the given files. */
function pack(name: string, files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratch, "pack-"));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    writeFileSync(join(dir, file), content);
  }
  const out = join(scratch, name);
  const tar = spawnSync("tar", ["-czf", out, "-C", dir, ...Object.keys(files)], { encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`);
  return out;
}

const MANIFEST = {
  name: "@proof/probe",
  version: "1.2.3",
  main: "index.js",
  scripts: { build: "tsc" },
  devDependencies: { typescript: "^5.0.0" },
  dependencies: { zod: "^4.6.6" },
};

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "ai-trust-proof-args-")));
  for (const dir of ["bin", "home", "tmp"]) mkdirSync(join(scratch, dir));
  for (const tool of ["npm", "git"]) {
    const stub = join(scratch, "bin", tool);
    writeFileSync(stub, `#!/bin/sh\necho "${STUB_CALLED} ${tool} $*" >&2\nexit 1\n`);
    chmodSync(stub, 0o755);
  }
  good = pack("proof-probe-1.2.3.tgz", {
    "package/package.json": JSON.stringify(MANIFEST),
    "package/index.js": "module.exports = {};\n",
  });
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function proof(args: string[], cwd = scratch) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: `${join(scratch, "bin")}:${process.env.PATH ?? ""}`,
      HOME: join(scratch, "home"),
      TMPDIR: join(scratch, "tmp"),
    },
  });
  return { stdout: res.stdout ?? "", stderr: res.stderr ?? "", status: res.status };
}

function expectRefused(run: ReturnType<typeof proof>, reason: string) {
  expect(run.status).toBe(2);
  expect(run.stdout).toBe("");
  expect(run.stderr).toContain(`proof:shared-tarball: ${reason} Nothing was run.\n\nUsage:\n`);
  expect(run.stderr).not.toContain(STUB_CALLED);
  expect(`${run.stdout}${run.stderr}`).not.toContain("RESULT:");
}

describe("proof:shared-tarball arguments", () => {
  it("takes one path that ends in .tgz or .tar.gz and resolves it", () => {
    expect(parseArgs(["a/shared-0.1.4.tgz"])).toEqual({ tarball: resolve("a/shared-0.1.4.tgz") });
    expect(parseArgs(["/abs/shared-0.1.4.tar.gz"])).toEqual({ tarball: "/abs/shared-0.1.4.tar.gz" });
    expect(parseArgs(["./-odd.tgz"])).toEqual({ tarball: resolve("-odd.tgz") });
  });

  it("asks for help with --help or -h, wherever it stands", () => {
    expect(parseArgs(["--help"])).toEqual({ help: true });
    expect(parseArgs(["-h"])).toEqual({ help: true });
    expect(parseArgs(["x.tgz", "--help"])).toEqual({ help: true });
  });

  it("refuses no path, two paths, an option it does not have and a name npm pack does not write", () => {
    expect(parseArgs([])).toEqual({ error: "no tarball path was given." });
    expect(parseArgs(["a.tgz", "b.tgz"])).toEqual({
      error: '2 paths were given ("a.tgz", "b.tgz"); the proof is of one tarball.',
    });
    expect(parseArgs(["--keep", "a.tgz"])).toEqual({ error: '"--keep" is not an option of this script.' });
    expect(parseArgs(["-a.tgz"])).toEqual({ error: '"-a.tgz" is not an option of this script.' });
    expect(parseArgs([""])).toEqual({ error: "the tarball path is empty." });
    expect(parseArgs(["  "])).toEqual({ error: "the tarball path is empty." });
    expect(parseArgs(["packages/shared"])).toEqual({
      error: '"packages/shared" does not end in .tgz or .tar.gz, so it is not a file `npm pack` wrote.',
    });
    expect(parseArgs(["@opena2a/shared@0.1.4"])).toEqual({
      error: '"@opena2a/shared@0.1.4" does not end in .tgz or .tar.gz, so it is not a file `npm pack` wrote.',
    });
  });
});

describe("proof:shared-tarball reading the tarball", () => {
  it("reads the name, version, size, hash and file list of a tarball", () => {
    const read = inspectTarball(good);
    expect(read.error).toBeUndefined();
    expect(read.name).toBe("@proof/probe");
    expect(read.version).toBe("1.2.3");
    expect(read.files).toEqual(["package/index.js", "package/package.json"]);
    const bytes = readFileSync(good);
    expect(read.size).toBe(bytes.length);
    expect(read.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(read.integrity).toBe("sha512-" + createHash("sha512").update(bytes).digest("base64"));
  });

  it("refuses a path with no file, a directory, and a file that is not a gzipped tar", () => {
    const missing = join(scratch, "missing-1.0.0.tgz");
    expect(inspectTarball(missing)).toEqual({ error: `the tarball ${missing} does not exist.` });
    const dir = join(scratch, "dir-1.0.0.tgz");
    mkdirSync(dir);
    expect(inspectTarball(dir)).toEqual({ error: `${dir} is not a file.` });
    const text = join(scratch, "text-1.0.0.tgz");
    writeFileSync(text, "not an archive\n");
    expect(inspectTarball(text)).toEqual({ error: `${text} is not a gzipped tar archive.` });
  });

  it("refuses an archive without package/package.json, and one whose manifest names no package or version", () => {
    const refusal = (file: string) => ({
      error: `${file} holds no package/package.json with a package name and a version, so it is not a tarball \`npm pack\` wrote.`,
    });
    const bare = pack("bare-1.0.0.tgz", { "other/readme.txt": "x" });
    expect(inspectTarball(bare)).toEqual(refusal(bare));
    const noVersion = pack("noversion-1.0.0.tgz", { "package/package.json": JSON.stringify({ name: "x" }) });
    expect(inspectTarball(noVersion)).toEqual(refusal(noVersion));
    const badName = pack("badname-1.0.0.tgz", {
      "package/package.json": JSON.stringify({ name: "../x", version: "1.0.0" }),
    });
    expect(inspectTarball(badName)).toEqual(refusal(badName));
    const notJson = pack("notjson-1.0.0.tgz", { "package/package.json": "{ nope" });
    expect(inspectTarball(notJson)).toEqual(refusal(notJson));
  });
});

describe("proof:shared-tarball stand-in packument", () => {
  const tarball = {
    name: "@proof/probe",
    version: "1.2.3",
    manifest: MANIFEST,
    integrity: "sha512-x",
    shasum: "abc",
  };
  const url = "http://127.0.0.1:1/-/proof-tarball/proof-probe-1.2.3.tgz";

  it("adds the tarball's version to the registry's versions and moves latest to it", () => {
    const upstream = {
      name: "@proof/probe",
      "dist-tags": { latest: "1.2.2", next: "2.0.0-rc.1" },
      versions: { "1.2.2": { name: "@proof/probe", version: "1.2.2", dist: { tarball: "https://r/p-1.2.2.tgz" } } },
    };
    const doc = withTarballVersion(upstream, tarball, url);
    expect(Object.keys(doc.versions)).toEqual(["1.2.2", "1.2.3"]);
    expect(doc.versions["1.2.2"]).toEqual(upstream.versions["1.2.2"]);
    expect(doc.versions["1.2.3"]).toEqual({
      name: "@proof/probe",
      version: "1.2.3",
      main: "index.js",
      dependencies: { zod: "^4.6.6" },
      dist: { tarball: url, integrity: "sha512-x", shasum: "abc" },
    });
    expect(doc["dist-tags"]).toEqual({ latest: "1.2.3", next: "2.0.0-rc.1" });
    // The registry's answer is not edited in place.
    expect(upstream["dist-tags"].latest).toBe("1.2.2");
    expect(Object.keys(upstream.versions)).toEqual(["1.2.2"]);
  });

  it("leaves latest where it is for a prerelease, and answers for a package the registry does not have", () => {
    const pre = { ...tarball, version: "2.0.0-rc.2", manifest: { ...MANIFEST, version: "2.0.0-rc.2" } };
    const doc = withTarballVersion({ "dist-tags": { latest: "1.2.2" }, versions: {} }, pre, url);
    expect(doc["dist-tags"]).toEqual({ latest: "1.2.2" });
    const fresh = withTarballVersion(null, tarball, url);
    expect(fresh.name).toBe("@proof/probe");
    expect(Object.keys(fresh.versions)).toEqual(["1.2.3"]);
    expect(fresh["dist-tags"]).toEqual({ latest: "1.2.3" });
  });
});

// The stubs are POSIX shell scripts.
describe.skipIf(process.platform === "win32")("proof:shared-tarball as a process", () => {
  it("is the script npm run proof:shared-tarball runs", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
    expect(pkg.scripts["proof:shared-tarball"]).toBe("node scripts/proof-shared-tarball.mjs");
  });

  it("prints the usage for --help and runs nothing", () => {
    const run = proof(["--help"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Usage:\n  npm run proof:shared-tarball -- <path-to-tarball>");
    expect(run.stderr).toBe("");
  });

  it("exits 2 with the reason and no result line when the arguments name no single tarball", () => {
    expectRefused(proof([]), "no tarball path was given.");
    expectRefused(proof([good, good]), `2 paths were given ("${good}", "${good}"); the proof is of one tarball.`);
    expectRefused(proof(["--target", good]), '"--target" is not an option of this script.');
    expectRefused(
      proof(["@opena2a/shared@0.1.4"]),
      '"@opena2a/shared@0.1.4" does not end in .tgz or .tar.gz, so it is not a file `npm pack` wrote.'
    );
  });

  it("exits 2 with the reason and no result line when the path is not a tarball npm pack wrote", () => {
    const missing = join(scratch, "nowhere", "shared-0.1.4.tgz");
    expectRefused(proof([missing]), `the tarball ${missing} does not exist.`);
    expectRefused(proof(["nowhere/shared-0.1.4.tgz"]), `the tarball ${missing} does not exist.`);
    const text = join(scratch, "plain-1.0.0.tgz");
    writeFileSync(text, "not an archive\n");
    expectRefused(proof([text]), `${text} is not a gzipped tar archive.`);
  });

  it("names the tarball it was given, and a proof that cannot run ends NOT safe with exit 1", () => {
    const run = proof([good]);
    const bytes = readFileSync(good);
    expect(run.stdout).toContain("Tarball:   proof-probe-1.2.3.tgz (@proof/probe@1.2.3)\n");
    expect(run.stdout).toContain(`  size:    ${bytes.length} bytes, 2 files\n`);
    expect(run.stdout).toContain(`  sha256:  ${createHash("sha256").update(bytes).digest("hex")}\n`);
    // The stub git clones nothing, so there is no clean copy to measure.
    const last = run.stdout.trimEnd().split("\n").pop();
    expect(last).toBe(
      "RESULT: ai-trust is NOT safe to resolve @proof/probe 1.2.3: the proof did not run to its end: " +
        "could not make a clean copy of this checkout with git clone"
    );
    expect(run.stdout).not.toContain("is safe to resolve");
    expect(run.status).toBe(1);
  });
});
