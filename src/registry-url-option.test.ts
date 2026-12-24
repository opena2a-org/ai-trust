/**
 * `--registry-url` with a value that is not an http(s) URL.
 *
 * The registry client refuses such a base URL by throwing a TypeError, and
 * `check`, `audit` and `batch` built the client with the value as given:
 * `ai-trust --registry-url notaurl check openai --no-scan` ended in that
 * TypeError and a stack trace of `node_modules` frames. The value is now
 * checked before any command runs, and the run ends with one line naming the
 * option and an example.
 *
 * Exercises the built `dist/index.js` end-to-end.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { CREDENTIALS_PROBLEM, isDefaultRegistry, registryUrlProblem } from "./utils/registry-url.js";

const CLI_PATH = resolve(__dirname, "../dist/index.js");

const EXPECTED =
  '--registry-url must be an http(s) URL, got "notaurl". Example: --registry-url https://api.oa2a.org';

let scratch: string;
let manifest: string;

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "ai-trust-registry-url-"));
  manifest = join(scratch, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({ name: "fixture", version: "1.0.0", dependencies: { express: "^4.0.0" } }),
  );
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function isolatedEnv(): NodeJS.ProcessEnv {
  // No host config, no consent file, no telemetry, no provider key.
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(scratch, "home"),
    OPENA2A_HOME: join(scratch, "home", ".opena2a"),
    XDG_CONFIG_HOME: join(scratch, "home", ".config"),
    NO_COLOR: "1",
    OPENA2A_TELEMETRY: "off",
  };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

function run(args: string[]): { stdout: string; stderr: string; status: number | null } {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: scratch,
    encoding: "utf8",
    timeout: 20000,
    env: isolatedEnv(),
  });
  return { stdout: res.stdout ?? "", stderr: res.stderr ?? "", status: res.status };
}

const COMMANDS: Array<{ label: string; args: () => string[] }> = [
  { label: "check", args: () => ["check", "openai", "--no-scan"] },
  { label: "audit", args: () => ["audit", manifest] },
  { label: "batch", args: () => ["batch", "x"] },
];

describe("--registry-url that is not an http(s) URL", () => {
  for (const { label, args } of COMMANDS) {
    it(`${label}: one line on stderr naming the option and an example, exit 1`, () => {
      const res = run(["--registry-url", "notaurl", ...args()]);
      expect(res.stderr).not.toContain("TypeError");
      expect(res.stderr).not.toContain("node_modules");
      expect(res.stderr).toBe(`Error: ${EXPECTED}\n`);
      expect(res.stdout).toBe("");
      expect(res.status).toBe(1);
    });
  }

  it("check --json: an error object on stdout with the same text, nothing on stderr, exit 1", () => {
    const res = run(["--registry-url", "notaurl", "--json", "check", "openai", "--no-scan"]);
    expect(JSON.parse(res.stdout)).toEqual({ error: EXPECTED });
    expect(res.stderr).toBe("");
    expect(res.status).toBe(1);
  });

  it("refuses a URL with a scheme other than http or https", () => {
    const res = run(["--registry-url", "ftp://api.oa2a.org", "batch", "x"]);
    expect(res.stderr).toBe(
      'Error: --registry-url must be an http(s) URL, got "ftp://api.oa2a.org". Example: --registry-url https://api.oa2a.org\n',
    );
    expect(res.status).toBe(1);
  });

  it("prints a value with control characters without them", () => {
    const res = run(["--registry-url", "bad\u009b2Jurl", "batch", "x"]);
    expect(res.stderr).toBe(
      'Error: --registry-url must be an http(s) URL, got "bad2Jurl". Example: --registry-url https://api.oa2a.org\n',
    );
    expect(res.status).toBe(1);
  });
});

// Placeholder userinfo: the test needs a URL with user:password@ in it.
const WITH_CREDENTIALS = "http://FAKE-USER:FAKE-PASSWORD@127.0.0.1:9";

describe("--registry-url with credentials in it", () => {
  for (const { label, args } of COMMANDS) {
    it(`${label}: refused before any request, the value not echoed, exit 1`, () => {
      const res = run(["--registry-url", WITH_CREDENTIALS, ...args()]);
      expect(res.stderr).toBe(`Error: ${CREDENTIALS_PROBLEM}\n`);
      expect(res.stderr).not.toContain("FAKE-PASSWORD");
      expect(res.stdout).toBe("");
      expect(res.status).toBe(1);
    });
  }

  it("check --json: the refusal as an error object on stdout, nothing on stderr, exit 1", () => {
    const res = run(["--registry-url", WITH_CREDENTIALS, "--json", "check", "x", "--no-scan"]);
    expect(JSON.parse(res.stdout)).toEqual({ error: CREDENTIALS_PROBLEM });
    expect(res.stdout).not.toContain("FAKE-PASSWORD");
    expect(res.stderr).toBe("");
    expect(res.status).toBe(1);
  });

  it("names the option, the user:password@ part and an example", () => {
    expect(CREDENTIALS_PROBLEM).toBe(
      "--registry-url must not include credentials (user:password@). ai-trust sends no credentials to the registry; pass the URL without them. Example: --registry-url https://api.oa2a.org",
    );
  });
});

describe("isDefaultRegistry", () => {
  it.each([
    ["the default URL", "https://api.oa2a.org", true],
    ["a trailing slash", "https://api.oa2a.org/", true],
    ["the host in upper case", "https://API.OA2A.ORG", true],
    ["the port of https written out", "https://api.oa2a.org:443", true],
    ["http", "http://api.oa2a.org", false],
    ["another port", "https://api.oa2a.org:8443", false],
    ["http on the port of https", "http://api.oa2a.org:443", false],
    ["a sub-domain", "https://staging.api.oa2a.org", false],
    ["the parent domain", "https://oa2a.org", false],
    ["a host that ends with the default host's name", "https://my-api.oa2a.org", false],
    ["a host that starts with the default host's name", "https://api.oa2a.org.example.com", false],
    ["the default host in the path", "https://example.com/api.oa2a.org", false],
    ["the default host in the query", "https://example.com/?u=https://api.oa2a.org", false],
    ["the default host as a user name", "https://api.oa2a.org@example.com", false],
    ["a blob: URL around the default URL", "blob:https://api.oa2a.org/x", false],
    ["a loopback URL", "http://127.0.0.1:8080", false],
    ["an empty string", "", false],
    ["a host with no scheme", "api.oa2a.org", false],
    ["a value that is not a URL", "notaurl", false],
  ])("%s: %s is %s", (_label, value, expected) => {
    expect(isDefaultRegistry(value)).toBe(expected);
  });
});

describe("registryUrlProblem", () => {
  it("refuses a URL with a user name, a password, or both", () => {
    expect(registryUrlProblem(WITH_CREDENTIALS)).toBe(CREDENTIALS_PROBLEM);
    expect(registryUrlProblem("https://FAKE-USER@api.oa2a.org")).toBe(CREDENTIALS_PROBLEM);
    expect(registryUrlProblem("https://:FAKE-PASSWORD@api.oa2a.org")).toBe(CREDENTIALS_PROBLEM);
  });

  it("quotes a value that does not parse or is not http(s) without its userinfo", () => {
    // Port out of range: does not parse, so the message quotes the value.
    const unparsable = registryUrlProblem("http://FAKE-USER:FAKE-PASSWORD@127.0.0.1:99999");
    expect(unparsable).toContain('got "http://127.0.0.1:99999".');
    expect(unparsable).not.toContain("FAKE-PASSWORD");
    const schemeless = registryUrlProblem("//FAKE-USER:FAKE-PASSWORD@api.oa2a.org");
    expect(schemeless).toContain('got "//api.oa2a.org".');
  });

  it("accepts http and https URLs", () => {
    expect(registryUrlProblem("https://api.oa2a.org")).toBeUndefined();
    expect(registryUrlProblem("http://localhost:8080")).toBeUndefined();
  });

  it("refuses a value that does not parse as a URL, an empty one, and other schemes", () => {
    expect(registryUrlProblem("notaurl")).toBe(EXPECTED);
    expect(registryUrlProblem("")).toContain('got "".');
    expect(registryUrlProblem("file:///etc/hosts")).toContain('got "file:///etc/hosts".');
  });
});
