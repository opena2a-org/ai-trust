/**
 * How the scanner's report is read when a record or a field of it is not
 * what the scanner writes.
 *
 * The pinned scanner (0.34.0) lists only failed checks in `findings`, each
 * with `passed: false` and one of the four severities; a check that did not
 * apply carries no `passed` and is listed in `allFindings` only. So a record
 * of `findings` that ai-trust cannot fully read is counted as failed and
 * high, and a report whose list or score has the wrong type ends the scan.
 *
 * The scanner is the stand-in `hma.test.ts` uses: `execFile` is mocked and
 * answers with the report text.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

vi.mock("node:util", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    promisify: vi.fn((fn: unknown) => fn),
  };
});

import { execFile } from "node:child_process";
import { HmaScanError, runHmaScan, type HmaScanResult } from "./hma.js";
import { scanLocalPath } from "./index.js";

/** The scanner writes `report` and exits 0. */
function scannerWrites(report: unknown): void {
  vi.mocked(execFile as any).mockResolvedValue({ stdout: JSON.stringify(report), stderr: "" });
}

/** The scanner writes `report` and exits 1, as it does when a check failed. */
function scannerWritesAndExits1(report: unknown): void {
  const error = new Error("Process exited with code 1");
  (error as any).code = 1;
  (error as any).stdout = JSON.stringify(report);
  (error as any).stderr = "";
  vi.mocked(execFile as any).mockRejectedValue(error);
}

async function scan(report: unknown): Promise<HmaScanResult> {
  scannerWrites(report);
  return runHmaScan("/tmp/test-pkg");
}

/** The error of a scan of `report`; the test fails when the scan gives a result. */
async function scanError(report: unknown): Promise<Error> {
  scannerWrites(report);
  try {
    await runHmaScan("/tmp/test-pkg");
  } catch (err: unknown) {
    return err as Error;
  }
  throw new Error("the scan gave a result");
}

/** A record as the scanner writes one, with `fields` in place of its own. */
function record(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    checkId: "TEST-001",
    name: "Test check",
    description: "A check of the test report",
    category: "test",
    severity: "medium",
    passed: false,
    message: "The test check failed",
    file: "index.js",
    ...fields,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a record of the report's findings list", () => {
  it("is read as failed and high when it has neither a pass flag nor a severity", async () => {
    const result = await scan({
      score: 95,
      maxScore: 100,
      findings: [{ checkId: "TEST-001", name: "Test check", message: "No pass flag", file: "index.js" }],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      checkId: "TEST-001",
      passed: false,
      severity: "high",
    });
  });

  it("is read as passed only when its pass flag is the boolean true", async () => {
    const result = await scan({
      score: 95,
      maxScore: 100,
      findings: [
        record({ checkId: "STRING-FALSE", passed: "false" }),
        record({ checkId: "ZERO", passed: 0 }),
        record({ checkId: "STRING-TRUE", passed: "true" }),
        record({ checkId: "ONE", passed: 1 }),
        record({ checkId: "NULL", passed: null }),
        record({ checkId: "OBJECT", passed: {} }),
        record({ checkId: "FALSE", passed: false }),
        record({ checkId: "TRUE", passed: true }),
      ],
    });

    expect(result.findings.map((f) => [f.checkId, f.passed])).toEqual([
      ["STRING-FALSE", false],
      ["ZERO", false],
      ["STRING-TRUE", false],
      ["ONE", false],
      ["NULL", false],
      ["OBJECT", false],
      ["FALSE", false],
      ["TRUE", true],
    ]);
  });

  it("keeps one of the four severities, in any letter case and with spaces around it", async () => {
    const result = await scan({
      score: 95,
      maxScore: 100,
      findings: [
        record({ severity: "critical" }),
        record({ severity: "high" }),
        record({ severity: "medium" }),
        record({ severity: "low" }),
        record({ severity: "HIGH" }),
        record({ severity: " critical " }),
        record({ severity: "Medium\n" }),
        record({ severity: "\tLOW" }),
      ],
    });

    expect(result.findings.map((f) => f.severity)).toEqual([
      "critical",
      "high",
      "medium",
      "low",
      "high",
      "critical",
      "medium",
      "low",
    ]);
  });

  it("is read as high when its severity is none of the four", async () => {
    const result = await scan({
      score: 95,
      maxScore: 100,
      findings: [
        record({ severity: "urgent" }),
        record({ severity: 5 }),
        record({ severity: null }),
        record({ severity: "" }),
        record({ severity: "info" }),
        record({ severity: ["low"] }),
        record({ severity: { level: "low" } }),
        record({ severity: "lowest" }),
      ],
    });

    expect(result.findings.map((f) => f.severity)).toEqual(Array.from({ length: 8 }, () => "high"));
  });

  it("drops a field of the wrong type and keeps one of the right type", async () => {
    const result = await scan({
      score: 95,
      maxScore: 100,
      findings: [
        {
          checkId: 7,
          name: ["Test check"],
          description: { text: "A check" },
          category: null,
          severity: "low",
          passed: false,
          message: "The test check failed",
          file: 3,
          line: "12",
          fix: { command: "none" },
          attackClass: 1,
        },
        record({ line: 12, fix: "Remove the line", attackClass: "TEST-CLASS" }),
      ],
    });

    expect(result.findings[0]).toEqual({
      checkId: "",
      name: "",
      description: "",
      category: "",
      severity: "low",
      passed: false,
      message: "The test check failed",
    });
    expect(result.findings[1]).toEqual({
      checkId: "TEST-001",
      name: "Test check",
      description: "A check of the test report",
      category: "test",
      severity: "medium",
      passed: false,
      message: "The test check failed",
      file: "index.js",
      line: 12,
      fix: "Remove the line",
      attackClass: "TEST-CLASS",
    });
  });

  it("does not change how the executed checks of allFindings are counted", async () => {
    const failed = record({ checkId: "TEST-FAIL" });
    const result = await scan({
      score: 95,
      maxScore: 100,
      // Read as failed here, where the scanner lists failures only.
      findings: [{ checkId: "TEST-SHORT", message: "No pass flag", file: "index.js" }],
      allFindings: [
        failed,
        record({ checkId: "TEST-PASS", passed: true }),
        // A check that did not apply: no pass flag, and not a passed check.
        { checkId: "TEST-NA", name: "Not applicable", category: "test", message: "No Dockerfile" },
      ],
    });

    expect(result.findings[0].passed).toBe(false);
    expect(result.checksEvaluated).toBe(3);
    expect(result.checksPassed).toBe(1);
  });
});

describe("a report whose findings list has the wrong type", () => {
  it.each([
    ["an object", {}, "an object"],
    ["a string", "none", "a string"],
    ["a number", 0, "a number"],
    ["null", null, "null"],
  ])("fails the scan when findings is %s", async (_label, findings, kind) => {
    const err = await scanError({ score: 95, maxScore: 100, findings });

    expect(err).toBeInstanceOf(HmaScanError);
    expect(err.message).toBe(
      `HMA scan failed: the scanner's report has a "findings" that is not a list (${kind})`,
    );
  });

  it.each([
    ["null", null, "null"],
    ["a string", "TEST-001", "a string"],
    ["a number", 3, "a number"],
    ["a list", [], "a list"],
  ])("fails the scan when an entry of findings is %s", async (_label, entry, kind) => {
    const err = await scanError({ score: 95, maxScore: 100, findings: [record({}), entry] });

    expect(err).toBeInstanceOf(HmaScanError);
    expect(err.message).toBe(
      `HMA scan failed: the scanner's report has a "findings" entry that is not an object (entry 2 is ${kind})`,
    );
  });

  it("fails the scan with the same message when the scanner exits 1 with that report", async () => {
    scannerWritesAndExits1({ score: 95, maxScore: 100, findings: [null] });

    await expect(runHmaScan("/tmp/test-pkg")).rejects.toThrow(
      `HMA scan failed: the scanner's report has a "findings" entry that is not an object (entry 1 is null)`,
    );
  });
});

describe("a report whose score has the wrong type", () => {
  it.each([
    ["score", "90", "a string"],
    ["score", null, "null"],
    ["score", [90], "a list"],
    ["maxScore", "100", "a string"],
    ["maxScore", null, "null"],
    ["maxScore", { value: 100 }, "an object"],
  ])("fails the scan when %s is %j", async (field, value, kind) => {
    const err = await scanError({ score: 95, maxScore: 100, findings: [], [field]: value });

    expect(err).toBeInstanceOf(HmaScanError);
    expect(err.message).toBe(
      `HMA scan failed: the scanner's report has a "${field}" that is not a finite number (${kind})`,
    );
  });

  it("fails the scan when a score is too large to be a finite number", async () => {
    // JSON.stringify writes Infinity as null, so the report is written out.
    for (const field of ["score", "maxScore"]) {
      const other = field === "score" ? '"maxScore": 100' : '"score": 95';
      vi.mocked(execFile as any).mockResolvedValue({
        stdout: `{"${field}": 1e999, ${other}, "findings": []}`,
        stderr: "",
      });

      await expect(runHmaScan("/tmp/test-pkg")).rejects.toThrow(
        `HMA scan failed: the scanner's report has a "${field}" that is not a finite number (a number)`,
      );
    }
  });

  it.each([0, -100])("fails the scan when maxScore is %d", async (maxScore) => {
    const err = await scanError({ score: 0, maxScore, findings: [] });

    expect(err).toBeInstanceOf(HmaScanError);
    expect(err.message).toBe(`HMA scan failed: the scanner's report has a "maxScore" that is not above 0`);
  });

  it("reads a report with no score, no maxScore and no findings list as 0 of 100 with no findings", async () => {
    const missing = await scan({ projectType: "library" });
    expect(missing.score).toBe(0);
    expect(missing.maxScore).toBe(100);
    expect(missing.findings).toEqual([]);

    const present = await scan({ score: 0, maxScore: 50, findings: [] });
    expect(present.score).toBe(0);
    expect(present.maxScore).toBe(50);

    await expect(scan({ maxScore: "100", findings: [] })).rejects.toBeInstanceOf(HmaScanError);
  });
});

describe("the verdict of a scan whose report has a record with no pass flag", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ai-trust-report-shape-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("is warning at a score of 95 of 100, not safe", async () => {
    scannerWrites({
      score: 95,
      maxScore: 100,
      projectType: "library",
      findings: [{ checkId: "TEST-001", name: "Test check", message: "No pass flag", file: "index.js" }],
    });

    const result = await scanLocalPath(dir, { deep: false });

    expect(result.scan.findings).toHaveLength(1);
    expect(result.scan.findings[0]).toMatchObject({ passed: false, severity: "high" });
    expect(result.trustScore).toBe(0.95);
    expect(result.verdict).toBe("warning");

    // The same score with no record listed is safe: the record is what lowers it.
    scannerWrites({ score: 95, maxScore: 100, projectType: "library", findings: [] });
    expect((await scanLocalPath(dir, { deep: false })).verdict).toBe("safe");
  });

  it("is warning when the record's severity is not one of the four", async () => {
    scannerWrites({
      score: 95,
      maxScore: 100,
      projectType: "library",
      findings: [record({ severity: "urgent" })],
    });

    const result = await scanLocalPath(dir, { deep: false });

    expect(result.verdict).toBe("warning");
  });
});
