/**
 * Whether a scan is shared with the registry.
 *
 * `check` and `audit` decide here, from the same inputs, so the two commands
 * cannot answer differently for the same flag and saved choice without the
 * difference being written below. The function reads and writes nothing:
 * the caller reads the saved choice, asks the question when told to, saves
 * the choice when there is one to save, prints the lines and sends the scans.
 *
 * The two commands differ only here:
 *   - `check` never asks, prints nothing about sharing, and counts every scan
 *     toward the opt-in tip.
 *   - `audit` asks on a terminal unless a flag or a saved choice answers,
 *     prints how to share when it cannot ask, and counts a scan toward the
 *     tip only when it shares it on a flag or a saved yes.
 *
 * The question `audit` asks has four answers. The lines printed before it
 * say what each one does:
 *   - y or yes: sends the scans and saves a yes, which also turns sharing on
 *     for later scans by ai-trust, hackmyagent and opena2a-cli.
 *   - once: sends this run's scans and writes nothing to the config file,
 *     not the scan count either.
 *   - n or no: sends nothing and saves a no, so `audit` does not ask again.
 *   - Enter, or any other reply: sends nothing and saves nothing.
 * src/contribution-decision-table.test.ts runs both commands over every
 * flag, saved choice and stdin and lists the cells where they differ.
 */

import { stripControlCharacters } from "../output/sanitize.js";
import { shellArg } from "../utils/shell-arg.js";

export type ContributionCommand = "check" | "audit";

export interface ContributionInputs {
  command: ContributionCommand;
  /** `--contribute` (true), `--no-contribute` (false), or neither. */
  flag: boolean | undefined;
  /** The saved choice: true, false, or undefined when none is saved. */
  saved: boolean | undefined;
  /** stdin is a terminal, so the question can be answered. */
  interactive: boolean;
  /** How many packages this run scanned. */
  scanned: number;
  /** The answer to the question, once it has been asked. */
  answer?: ShareAnswer;
  /**
   * The dependency file `audit` read, as the user gave it. The command
   * `audit` prints for sharing the scans names it.
   */
  file?: string;
}

export interface ContributionLine {
  text: string;
  style?: "bold" | "gray" | "cyan";
}

export interface ContributionDecision {
  /** Ask SHARE_QUESTION, then decide again with the answer. */
  prompt: boolean;
  /** Send the scans to the registry. */
  send: boolean;
  /** The choice to save in the config file, when there is one. */
  save?: boolean;
  /** Lines to print on stderr, before the question when there is one. */
  lines: ContributionLine[];
  /** Count the scans toward the opt-in tip, which is printed once it is due. */
  countScans: boolean;
}

/** The question `audit` asks; Enter sends nothing and saves nothing. */
export const SHARE_QUESTION = "Share these scans with the community?";

/** The replies the question takes besides yes and no. */
export const SHARE_WORDS = ["once"] as const;

/**
 * A reply to SHARE_QUESTION: y or yes, n or no, once, or "" for Enter and
 * for any other reply.
 */
export type ShareAnswer = "yes" | "no" | (typeof SHARE_WORDS)[number] | "";

/** The config file a saved choice goes to, as the lines name it. */
const CONFIG_FILE = "~/.opena2a/config.json";

/** The tools that read the saved choice, as `config contribute` names them. */
const TOOLS = "ai-trust, hackmyagent and opena2a-cli";

/**
 * What a shared scan sends, in one line: the fields of the summary
 * (telemetry/contribute.ts) and of the per-check results
 * (telemetry/publish.ts).
 */
const WHAT_IS_SENT =
  "  Sharing sends, for each package: its name, version and ecosystem; its score, " +
  "maximum score and verdict; the project type; the counts of checks run, passed and " +
  "failed by severity; for each check the scanner lists, its ID, pass or fail, " +
  "severity, category and attack class; the tool name and version; and the times of " +
  "the scan and of the upload. No file path, source code or finding text is sent.";

const NOTHING: ContributionDecision = {
  prompt: false,
  send: false,
  lines: [],
  countScans: false,
};

export function decideContribution(input: ContributionInputs): ContributionDecision {
  const { command, flag, saved, interactive, scanned, answer, file } = input;

  // A flag answers for this run either way; without one, only a saved true
  // is consent.
  const consent = flag !== undefined ? flag : saved === true;
  if (consent) return { prompt: false, send: true, lines: [], countScans: true };

  if (command === "check") return { ...NOTHING, countScans: true };

  // audit, not sharing so far.
  if (flag === false) return NOTHING;
  if (!interactive) {
    // The file as the user gave it, without control characters, as one
    // shell word.
    const target = file !== undefined ? shellArg(stripControlCharacters(file)) : "<file>";
    return {
      ...NOTHING,
      lines: [
        { text: "" },
        {
          text: `  ${scanned} package(s) scanned for the first time. Share with the community:`,
          style: "gray",
        },
        { text: `    ai-trust audit ${target} --scan-missing --contribute`, style: "cyan" },
      ],
    };
  }
  // A saved no already answers the question.
  if (saved === false) return NOTHING;
  if (answer === undefined) {
    return {
      ...NOTHING,
      prompt: true,
      lines: [
        { text: "" },
        {
          text: `  You just scanned ${scanned} package(s) with no community trust data.`,
          style: "bold",
        },
        { text: WHAT_IS_SENT, style: "gray" },
        {
          text:
            "  y: sends them with a contributor token, a hash of the hostname, the username " +
            "and a random salt kept on this machine, and saves a yes in " +
            `${CONFIG_FILE}, which turns sharing on for later scans by ${TOOLS} on this machine.`,
          style: "gray",
        },
        {
          text: "  once: sends this run's scans without that token and saves no choice.",
          style: "gray",
        },
        {
          text: "  n: sends nothing and saves a no in the same file, so audit does not ask again.",
          style: "gray",
        },
        { text: "  Enter: sends nothing and saves no choice.", style: "gray" },
        {
          text:
            "  What comes back: nothing to this run. The registry uses shared scans to " +
            "calculate the trust scores it gives for these packages.",
          style: "gray",
        },
        { text: "" },
      ],
    };
  }
  if (answer === "yes") {
    return {
      prompt: false,
      send: true,
      save: true,
      lines: [
        {
          text: `  Sharing is on for ${TOOLS}. Turn it off: ai-trust config contribute off`,
          style: "gray",
        },
      ],
      countScans: true,
    };
  }
  if (answer === "once") {
    // Nothing is saved: no choice, and no scan count either, so the config
    // file is as it was before the run.
    return {
      prompt: false,
      send: true,
      lines: [{ text: "  No choice is saved.", style: "gray" }],
      countScans: false,
    };
  }
  if (answer === "no") return { ...NOTHING, save: false };
  // Enter, or a reply that is none of y, n and once.
  return {
    ...NOTHING,
    lines: [{ text: "  Nothing is sent and no choice is saved.", style: "gray" }],
  };
}
