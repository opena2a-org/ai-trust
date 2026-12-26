/**
 * ai-trust audit - Parse dependency files and batch query trust.
 * Supports scanning missing packages locally with HMA.
 */

import chalk from "chalk";
import type { Command } from "commander";
import type { BatchResponse, TrustAnswer } from "@opena2a/registry-client";
import {
  createRegistryClient,
  registryErrorMessage,
  registryFailure,
} from "../utils/registry-client.js";
import { parseDependencyFile, detectEcosystem } from "../utils/parser.js";
import { findAuditFile } from "../utils/audit-file.js";
import { minTrustOption, parseMinTrust } from "../utils/min-trust.js";
import { shellArg } from "../utils/shell-arg.js";
import {
  capLength,
  redactUrlUserinfo,
  stripControlCharacters,
} from "../output/sanitize.js";
import {
  formatBatchResults,
  formatJson,
} from "../output/formatter.js";
import { trustGate } from "../output/trust-gate.js";
import {
  isHmaAvailable,
  reinstallCommand,
  scanPackage,
  scannerNodeVersionProblem,
  scannerTempDirProblem,
} from "../scanner/index.js";
import type { ScanResult } from "../scanner/index.js";
import { auditFileRefusal } from "../utils/audit-file.js";
import { confirm } from "../utils/prompt.js";
import { shareScans } from "../telemetry/index.js";
import { NO_REGISTRY_WINS_LINE, REGISTRY_NOT_ASKED_LINE } from "../utils/no-registry.js";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

const require = createRequire(import.meta.url);
const pkg = require("../../package.json");
const AI_TRUST_VERSION: string = pkg.version;

interface AuditOptions {
  minTrust: string;
  scanMissing?: boolean;
  contribute?: boolean;
  /** Enable NanoMind semantic analysis (--deep / --no-deep). Defaults to true. */
  deep?: boolean;
}

export function registerAuditCommand(program: Command): void {
  program
    .command("audit <file>")
    .description(
      "Audit dependencies from package.json or requirements.txt"
    )
    .addOption(minTrustOption())
    .option(
      "--scan-missing",
      "download and scan the packages the registry has no data for"
    )
    .option(
      "--contribute",
      "contribute scan results to community registry"
    )
    .option(
      "--no-contribute",
      "do not share these scans' results with the community registry (overrides config)"
    )
    .option(
      "--no-deep",
      "disable NanoMind semantic analysis (static checks only)"
    )
    .action(async (file: string, opts: AuditOptions) => {
      const globalOpts = program.opts() as {
        registryUrl: string;
        json: boolean;
        /** False with --no-registry. */
        registry?: boolean;
      };
      const noRegistry = globalOpts.registry === false;

      // With --json a usage error is the `error` of one object on stdout, as
      // for a --registry-url usage error.
      const parsedMinTrust = parseMinTrust(opts.minTrust);
      if ("problem" in parsedMinTrust) {
        const { problem } = parsedMinTrust;
        if (globalOpts.json) {
          console.log(formatJson({ error: problem }));
        } else {
          console.error(`Error: ${problem}`);
        }
        process.exitCode = 1;
        return;
      }
      const minTrust = parsedMinTrust.level;

      // Refused before it is read: each line of another file would be
      // looked up as a package name.
      const refusal = auditFileRefusal(file);
      if (refusal) {
        if (globalOpts.json) {
          console.log(formatJson({ file, error: refusal.message }));
        } else {
          console.error(`Error: ${stripControlCharacters(refusal.message)}`);
          // The refusal already names the files audit reads.
          console.error(`  Next: ${missingFileNextCommand(file)}`);
        }
        process.exitCode = 1;
        return;
      }

      try {
        const packages = await parseDependencyFile(file);
        const ecosystem = detectEcosystem(file);

        if (packages.length === 0) {
          // With --json stdout is the `results` and `meta` of an audit, as
          // for a file that lists packages: no results and counts of 0.
          if (globalOpts.json) {
            const noPackages: BatchResponse = {
              results: [],
              meta: { total: 0, found: 0, notFound: 0 },
            };
            console.log(formatJson(noPackages));
          } else {
            console.log("No dependencies found in the specified file.");
          }
          return;
        }

        // The limit is the batch API's: with --no-registry no batch is sent.
        if (!noRegistry && packages.length > 100) {
          const problem = `Too many dependencies (${packages.length}). The batch API supports a maximum of 100 packages per request.`;
          if (globalOpts.json) {
            console.log(formatJson({ file, error: problem }));
          } else {
            console.error(`Error: ${problem}`);
          }
          process.exitCode = 1;
          return;
        }

        const scanOpts = {
          deep: opts.deep ?? true,
          ecosystem,
          manifestNames: packages.map((p) => p.name),
          file,
        };

        // --no-registry: no registry client and no batch. Every dependency
        // is treated as one the registry has no data for and scanned, as
        // --scan-missing scans those, without the question a terminal is
        // asked. Sharing is decided as with --no-contribute: nothing is sent.
        if (noRegistry) {
          console.error(chalk.dim(REGISTRY_NOT_ASKED_LINE));
          if (opts.contribute === true) console.error(chalk.dim(NO_REGISTRY_WINS_LINE));
          const response = notAskedResponse(packages.map((p) => p.name));
          await scanMissingPackages(
            [...response.results],
            response.results,
            { ...opts, contribute: false },
            globalOpts.registryUrl,
            { ...scanOpts, registryNotAsked: true }
          );
          // The counts are of this run's scans: `found` is the dependencies
          // scanned, `notFound` the ones that could not be.
          const found = response.results.filter((r) => r.found).length;
          response.meta = { ...response.meta, found, notFound: response.meta.total - found };
          if (globalOpts.json) {
            // `registryAsked: false` marks every result as this run's own:
            // `found: false` is then a dependency that was not scanned, not
            // one the registry does not have.
            console.log(
              formatJson({
                ...response,
                // A dependency that was not scanned is its name alone:
                // the trust level 0 it holds here is no one's answer, and 0
                // is the level of a blocked package.
                results: response.results.map((r) =>
                  r.found ? { ...r, ecosystem } : { name: r.name, found: false, ecosystem }
                ),
                registryAsked: false,
              })
            );
          } else {
            console.log(
              formatBatchResults(response, minTrust, {
                file,
                scannedMissing: true,
                ecosystem,
                terminalWidth: process.stdout.columns,
                registryNotAsked: true,
              }),
            );
          }
          if (!trustGate(response.results, minTrust).passed) {
            process.exitCode = 2;
          }
          return;
        }

        const client = createRegistryClient({
          baseUrl: globalOpts.registryUrl,
          userAgent: `ai-trust/${AI_TRUST_VERSION}`,
        });
        const response = await client.batchQuery(packages);

        // Scan every package the registry hasn't seen. Name-only heuristics
        // aren't safe here: an attacker publishing a squat named like a
        // common library (e.g. @types/malicious-mcp) would otherwise be
        // filtered out and never scanned. Registry-confirmed libraries are
        // already filtered by the `r.found` check — they'll appear in the
        // trust table with their registry trust data and the downstream
        // formatter groups them into the "out of scope" footer.
        const notFound = response.results.filter((r) => !r.found);
        // After a scan of the missing packages, the next step for one that
        // is still missing is to check it, not to run the same scan again.
        let scannedMissing = false;
        if (notFound.length > 0 && opts.scanMissing) {
          scannedMissing = true;
          await scanMissingPackages(
            notFound,
            response.results,
            opts,
            globalOpts.registryUrl,
            scanOpts
          );
        } else if (
          notFound.length > 0 &&
          !opts.scanMissing &&
          process.stdin.isTTY
        ) {
          // Interactive: offer to scan
          const shouldScan = await confirm(
            `${notFound.length} package(s) not in registry. Scan locally?`,
            true
          );
          if (shouldScan) {
            scannedMissing = true;
            if (!(await isHmaAvailable())) {
              reportHmaUnavailable();
            } else {
              await scanMissingPackages(
                notFound,
                response.results,
                opts,
                globalOpts.registryUrl,
                scanOpts
              );
            }
          }
        }

        if (globalOpts.json) {
          // The registry's batch answers do not echo the ecosystem the
          // packages were queried under, so tag each result with it: a JSON
          // consumer can then tell a requirements.txt audit (pypi) from a
          // package.json audit (npm) without re-deriving it from the path.
          console.log(
            formatJson({
              ...response,
              results: response.results.map((r) => ({ ...r, ecosystem })),
            })
          );
        } else {
          console.log(
            formatBatchResults(response, minTrust, {
              file,
              scannedMissing,
              ecosystem,
              terminalWidth: process.stdout.columns,
            }),
          );
        }

        // The text's Summary reads the same gate, so it says the audit
        // failed exactly when the exit code is 2.
        if (!trustGate(response.results, minTrust).passed) {
          process.exitCode = 2;
        }
      } catch (err: unknown) {
        const errno =
          err instanceof Error && "code" in err
            ? (err as NodeJS.ErrnoException).code
            : undefined;
        const fileMissing = errno === "ENOENT";
        const isDirectory = errno === "EISDIR";
        const nameTooLong = errno === "ENAMETOOLONG";
        const message = fileMissing
          ? `File not found: ${file}`
          : isDirectory
            ? `${file} is a directory, not a dependency file`
            : nameTooLong
              ? nameTooLongMessage(file)
              : registryErrorMessage(err);

        // A registry error can quote the request URL, and the URL's user name
        // and password with it.
        if (globalOpts.json) {
          console.log(formatJson({ file, error: redactUrlUserinfo(message) }));
        } else {
          // A registry error can quote the registry's response body.
          console.error(`Error: ${redactUrlUserinfo(stripControlCharacters(message))}`);
          // Set for a request the registry did not answer and for an answer
          // with an error status or a body that is not JSON, as in
          // `check --no-scan` and `batch`.
          const failure = registryFailure(err, globalOpts.registryUrl);
          if (fileMissing || isDirectory || nameTooLong) {
            console.error(
              "  No dependencies were checked. The audit command reads package.json or requirements.txt."
            );
            console.error(
              `  Next: ${isDirectory ? directoryNextCommand(file) : missingFileNextCommand(file)}`
            );
          } else if (failure) {
            console.error(`  No dependencies were checked: ${failure}.`);
            // `check` scans a package when its registry lookup fails.
            const target = detectEcosystem(file) === "pypi" ? "pip:<package>" : "<package>";
            console.error(
              `  Next: run the audit again when the registry answers, or scan one package locally with ai-trust check ${target}`
            );
          }
        }
        process.exitCode = 1;
      }
    });
}

/** The longest a file name is shown in an error message, "..." included. */
const MAX_SHOWN_NAME = 60;

/**
 * The error for a file name the file system refused as too long. Node's
 * ENAMETOOLONG message repeats the whole name; this one shows the name's
 * length in bytes and its first characters.
 */
function nameTooLongMessage(file: string): string {
  return `File name is longer than the file system allows (${Buffer.byteLength(file)} bytes): ${capLength(file, MAX_SHOWN_NAME)}`;
}

/**
 * The command to suggest after `audit <file>` found no file, was given a
 * file it does not read, or a name too long to open. When the argument was
 * a bare name and the current directory holds a file audit reads, that file
 * is the next step; otherwise the help, which runs anywhere and lists what
 * the command accepts.
 */
function missingFileNextCommand(file: string): string {
  const found = basename(file) === file ? findAuditFile() : null;
  return found && found !== file ? `ai-trust audit ${found}` : "ai-trust audit --help";
}

/**
 * The command to suggest after `audit <directory>`: the file audit reads in
 * that directory when there is one, otherwise the help.
 */
function directoryNextCommand(dir: string): string {
  const found = findAuditFile(dir);
  return found ? `ai-trust audit ${shellArg(join(dir, found))}` : "ai-trust audit --help";
}

/**
 * The dependency-file name a registry answer refers to, or undefined when
 * the file lists no such package. Names are compared ignoring case for npm,
 * and after PEP 503 normalization for PyPI.
 */
function manifestNameFor(
  answerName: string,
  manifestNames: readonly string[],
  ecosystem: "npm" | "pypi" = "npm"
): string | undefined {
  const key = (s: string): string =>
    ecosystem === "pypi" ? s.toLowerCase().replace(/[-_.]+/g, "-") : s.toLowerCase();
  if (manifestNames.includes(answerName)) return answerName;
  return manifestNames.find((m) => key(m) === key(answerName));
}

/**
 * What `audit --no-registry` starts from: each name of the dependency file
 * as a dependency there is no data for, the values the registry client gives
 * a name the registry does not have. Nothing here came from the registry.
 */
function notAskedResponse(names: readonly string[]): BatchResponse {
  return {
    results: names.map((name) => ({
      name,
      found: false,
      trustLevel: 0,
      trustScore: 0,
      verdict: "unknown",
    })),
    meta: { total: names.length, found: 0, notFound: names.length },
  };
}

/** Say why the scanner cannot run, for an isHmaAvailable() that answered false. */
function reportHmaUnavailable(): void {
  const startProblem = scannerNodeVersionProblem() ?? scannerTempDirProblem();
  if (startProblem) {
    console.error(
      `HMA (HackMyAgent) is required for scanning, and it could not be started. ${startProblem}`
    );
    return;
  }
  console.error(
    "HMA (HackMyAgent) is required for scanning. ai-trust runs the hackmyagent version it pins as a dependency, and that copy could not be run. Reinstall it:"
  );
  console.error(`  ${reinstallCommand()}`);
}

/**
 * Scan packages not found in registry and update the results array in-place.
 * Each download uses the name from the dependency file, never the name the
 * registry sent back.
 */
async function scanMissingPackages(
  notFound: TrustAnswer[],
  allResults: TrustAnswer[],
  opts: AuditOptions,
  registryUrl: string,
  scanOpts: {
    deep: boolean;
    ecosystem?: "npm" | "pypi";
    manifestNames: readonly string[];
    /** The dependency file, as the user gave it. */
    file: string;
    /**
     * `audit --no-registry`: the packages are every dependency of the file,
     * not the ones the registry answered it does not have.
     */
    registryNotAsked?: boolean;
  }
): Promise<void> {
  const available = await isHmaAvailable();
  if (!available) {
    reportHmaUnavailable();
    return;
  }

  console.error(
    chalk.gray(
      scanOpts.registryNotAsked
        ? `Scanning ${notFound.length} package(s)...`
        : `Scanning ${notFound.length} missing package(s)...`
    )
  );

  const scannedResults: { name: string; scanResult: ScanResult }[] = [];

  for (const pkg of notFound) {
    const target = manifestNameFor(pkg.name, scanOpts.manifestNames, scanOpts.ecosystem);
    if (target === undefined) {
      // The name is the one the registry returned: control characters are
      // removed before it is printed.
      console.error(
        chalk.yellow(
          `  Not scanning ${stripControlCharacters(pkg.name)}: the registry answered with a name the dependency file does not list.`
        )
      );
      continue;
    }
    const printedName = stripControlCharacters(target);
    try {
      console.error(chalk.gray(`  Scanning ${printedName}...`));
      const scanResult = await scanPackage(target, {
        deep: scanOpts.deep,
        ecosystem: scanOpts.ecosystem,
      });

      // Update the result in-place
      const idx = allResults.findIndex((r) => r.name === pkg.name);
      if (idx !== -1) {
        allResults[idx] = {
          ...allResults[idx],
          found: true,
          trustLevel: scanResult.trustLevel,
          trustScore: scanResult.trustScore,
          verdict: scanResult.verdict,
          scanStatus: "local",
        };
      }

      scannedResults.push({ name: target, scanResult });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(
        chalk.yellow(`  Could not scan ${printedName}: ${stripControlCharacters(message)}`)
      );
    }
  }

  // The scan pings and the community contribution for every scanned package:
  // whether to share is decided by decideContribution, with the same inputs
  // as `check`.
  await shareScans("audit", scannedResults, {
    flag: opts.contribute,
    registryUrl,
    ecosystem: scanOpts.ecosystem ?? "npm",
    file: scanOpts.file,
  });
}
