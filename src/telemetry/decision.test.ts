/**
 * decideContribution over the cells of the decision table that
 * src/contribution-decision-table.test.ts runs through the built CLI. Each
 * row here is that table's row in the function's terms, recorded from the
 * same runs: a prompt, the scan ping (sent on the decision made before any
 * answer), whether the scans were sent (after the answer "y" when asked),
 * the choice saved, whether ai-trust counted the scan, and the lines.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  decideContribution,
  SHARE_QUESTION,
  SHARE_WORDS,
  type ContributionCommand,
  type ShareAnswer,
} from "./decision.js";

type Flag = "--contribute" | "--no-contribute" | "none";
type Saved = "absent" | "true" | "false" | '"true"' | '"false"' | "invalid";
type Stdin = "terminal" | "pipe";

const FLAG: Record<Flag, boolean | undefined> = {
  "--contribute": true,
  "--no-contribute": false,
  none: undefined,
};

/** What readContributeChoice returns for each saved file of the table. */
const READING: Record<Saved, boolean | undefined> = {
  absent: undefined,
  true: true,
  false: false,
  '"true"': undefined,
  '"false"': undefined,
  invalid: undefined,
};

/** The dependency file `audit` read in the table's runs; `check` reads none. */
const FILE = "package.json";

/** The lines `audit` prints before the question, for one package scanned. */
const BEFORE_THE_QUESTION = [
  "  You just scanned 1 package(s) with no community trust data.",
  "  Sharing sends, for each package: its name, version and ecosystem; its score, maximum score and verdict; the project type; the counts of checks run, passed and failed by severity; for each check the scanner lists, its ID, pass or fail, severity, category and attack class; the tool name and version; and the times of the scan and of the upload. No file path, source code or finding text is sent.",
  "  y: sends them with a contributor token, a hash of the hostname, the username and a random salt kept on this machine, and saves a yes in ~/.opena2a/config.json, which turns sharing on for later scans by ai-trust, hackmyagent and opena2a-cli on this machine.",
  "  once: sends this run's scans without that token and saves no choice.",
  "  n: sends nothing and saves a no in the same file, so audit does not ask again.",
  "  Enter: sends nothing and saves no choice.",
  "  What comes back: nothing to this run. The registry uses shared scans to calculate the trust scores it gives for these packages.",
];
const AFTER_YES = "  Sharing is on for ai-trust, hackmyagent and opena2a-cli. Turn it off: ai-trust config contribute off";
const AFTER_ONCE = "  No choice is saved.";
const AFTER_ENTER = "  Nothing is sent and no choice is saved.";
const ASKED = [...BEFORE_THE_QUESTION, AFTER_YES];
const HOW_TO_SHARE = [
  "  1 package(s) scanned for the first time. Share with the community:",
  `    ai-trust audit ${FILE} --scan-missing --contribute`,
];

type Row = [ContributionCommand, Flag, Saved, Stdin, boolean, boolean, boolean, boolean | undefined, boolean, string[]];
const TABLE: Row[] = [
  // command, flag, saved, stdin, prompt, scan ping, sent, saved choice, counted, lines
  ["check", "--contribute", "absent", "terminal", false, true, true, undefined, true, []],
  ["check", "--contribute", "absent", "pipe", false, true, true, undefined, true, []],
  ["check", "--contribute", "true", "terminal", false, true, true, undefined, true, []],
  ["check", "--contribute", "true", "pipe", false, true, true, undefined, true, []],
  ["check", "--contribute", "false", "terminal", false, true, true, undefined, true, []],
  ["check", "--contribute", "false", "pipe", false, true, true, undefined, true, []],
  ["check", "--contribute", "\"true\"", "terminal", false, true, true, undefined, true, []],
  ["check", "--contribute", "\"true\"", "pipe", false, true, true, undefined, true, []],
  ["check", "--contribute", "\"false\"", "terminal", false, true, true, undefined, true, []],
  ["check", "--contribute", "\"false\"", "pipe", false, true, true, undefined, true, []],
  ["check", "--contribute", "invalid", "terminal", false, true, true, undefined, true, []],
  ["check", "--contribute", "invalid", "pipe", false, true, true, undefined, true, []],
  ["check", "--no-contribute", "absent", "terminal", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "absent", "pipe", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "true", "terminal", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "true", "pipe", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "false", "terminal", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "false", "pipe", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "\"true\"", "terminal", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "\"true\"", "pipe", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "\"false\"", "terminal", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "\"false\"", "pipe", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "invalid", "terminal", false, false, false, undefined, true, []],
  ["check", "--no-contribute", "invalid", "pipe", false, false, false, undefined, true, []],
  ["check", "none", "absent", "terminal", false, false, false, undefined, true, []],
  ["check", "none", "absent", "pipe", false, false, false, undefined, true, []],
  ["check", "none", "true", "terminal", false, true, true, undefined, true, []],
  ["check", "none", "true", "pipe", false, true, true, undefined, true, []],
  ["check", "none", "false", "terminal", false, false, false, undefined, true, []],
  ["check", "none", "false", "pipe", false, false, false, undefined, true, []],
  ["check", "none", "\"true\"", "terminal", false, false, false, undefined, true, []],
  ["check", "none", "\"true\"", "pipe", false, false, false, undefined, true, []],
  ["check", "none", "\"false\"", "terminal", false, false, false, undefined, true, []],
  ["check", "none", "\"false\"", "pipe", false, false, false, undefined, true, []],
  ["check", "none", "invalid", "terminal", false, false, false, undefined, true, []],
  ["check", "none", "invalid", "pipe", false, false, false, undefined, true, []],
  ["audit", "--contribute", "absent", "terminal", false, true, true, undefined, true, []],
  ["audit", "--contribute", "absent", "pipe", false, true, true, undefined, true, []],
  ["audit", "--contribute", "true", "terminal", false, true, true, undefined, true, []],
  ["audit", "--contribute", "true", "pipe", false, true, true, undefined, true, []],
  ["audit", "--contribute", "false", "terminal", false, true, true, undefined, true, []],
  ["audit", "--contribute", "false", "pipe", false, true, true, undefined, true, []],
  ["audit", "--contribute", "\"true\"", "terminal", false, true, true, undefined, true, []],
  ["audit", "--contribute", "\"true\"", "pipe", false, true, true, undefined, true, []],
  ["audit", "--contribute", "\"false\"", "terminal", false, true, true, undefined, true, []],
  ["audit", "--contribute", "\"false\"", "pipe", false, true, true, undefined, true, []],
  ["audit", "--contribute", "invalid", "terminal", false, true, true, undefined, true, []],
  ["audit", "--contribute", "invalid", "pipe", false, true, true, undefined, true, []],
  ["audit", "--no-contribute", "absent", "terminal", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "absent", "pipe", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "true", "terminal", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "true", "pipe", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "false", "terminal", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "false", "pipe", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "\"true\"", "terminal", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "\"true\"", "pipe", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "\"false\"", "terminal", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "\"false\"", "pipe", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "invalid", "terminal", false, false, false, undefined, false, []],
  ["audit", "--no-contribute", "invalid", "pipe", false, false, false, undefined, false, []],
  ["audit", "none", "absent", "terminal", true, false, true, true, true, ASKED],
  ["audit", "none", "absent", "pipe", false, false, false, undefined, false, HOW_TO_SHARE],
  ["audit", "none", "true", "terminal", false, true, true, undefined, true, []],
  ["audit", "none", "true", "pipe", false, true, true, undefined, true, []],
  ["audit", "none", "false", "terminal", false, false, false, undefined, false, []],
  ["audit", "none", "false", "pipe", false, false, false, undefined, false, HOW_TO_SHARE],
  ["audit", "none", "\"true\"", "terminal", true, false, true, true, true, ASKED],
  ["audit", "none", "\"true\"", "pipe", false, false, false, undefined, false, HOW_TO_SHARE],
  ["audit", "none", "\"false\"", "terminal", true, false, true, true, true, ASKED],
  ["audit", "none", "\"false\"", "pipe", false, false, false, undefined, false, HOW_TO_SHARE],
  ["audit", "none", "invalid", "terminal", true, false, true, true, true, ASKED],
  ["audit", "none", "invalid", "pipe", false, false, false, undefined, false, HOW_TO_SHARE],
];

describe("decideContribution", () => {
  it.each(TABLE)("%s %s, saved %s, stdin %s", (command, flag, saved, stdin, prompt, ping, sent, save, counted, lines) => {
    const inputs = {
      command,
      flag: FLAG[flag],
      saved: READING[saved],
      interactive: stdin === "terminal",
      scanned: 1,
      file: command === "audit" ? FILE : undefined,
    };
    const first = decideContribution(inputs);
    // The answer the table gives a prompt is "y".
    const last = first.prompt ? decideContribution({ ...inputs, answer: "yes" }) : first;
    const printed = [...first.lines, ...(first.prompt ? last.lines : [])]
      .map((l) => l.text)
      .filter((t) => t !== "");

    expect({
      prompt: first.prompt,
      ping: first.send,
      sent: last.send,
      save: last.save,
      counted: last.countScans,
      printed,
    }).toEqual({ prompt, ping, sent, save, counted, printed: lines });
  });

  it("asks the question the table shows", () => {
    expect(SHARE_QUESTION).toBe("Share these scans with the community?");
  });

  it("takes once besides yes and no", () => {
    expect(SHARE_WORDS).toEqual(["once"]);
  });

  describe("the answers to the question", () => {
    const answered = (answer: ShareAnswer) =>
      decideContribution({
        command: "audit",
        flag: undefined,
        saved: undefined,
        interactive: true,
        scanned: 1,
        answer,
      });

    it("yes sends the scans, saves a yes and counts the scan", () => {
      expect(answered("yes")).toEqual({
        prompt: false,
        send: true,
        save: true,
        lines: [{ text: AFTER_YES, style: "gray" }],
        countScans: true,
      });
    });

    it("once sends this run's scans and saves nothing: no choice and no scan count", () => {
      const decision = answered("once");
      expect(decision).toEqual({
        prompt: false,
        send: true,
        lines: [{ text: AFTER_ONCE, style: "gray" }],
        countScans: false,
      });
      expect("save" in decision).toBe(false);
    });

    it("no saves a no and then shares, counts and prints nothing", () => {
      expect(answered("no")).toEqual({ prompt: false, send: false, save: false, lines: [], countScans: false });
    });

    it("Enter, the empty answer, sends nothing and saves nothing", () => {
      const decision = answered("");
      expect(decision).toEqual({
        prompt: false,
        send: false,
        lines: [{ text: AFTER_ENTER, style: "gray" }],
        countScans: false,
      });
      expect("save" in decision).toBe(false);
    });
  });

  describe("the lines printed before the question", () => {
    const before = decideContribution({
      command: "audit",
      flag: undefined,
      saved: undefined,
      interactive: true,
      scanned: 1,
    }).lines.map((l) => l.text);

    it("are these lines, between two blank lines", () => {
      expect(before).toEqual(["", ...BEFORE_THE_QUESTION, ""]);
    });

    it("name the three tools a yes turns sharing on for, and the file it is saved in", () => {
      const yes = before.find((l) => l.startsWith("  y: ")) ?? "";
      for (const tool of ["ai-trust", "hackmyagent", "opena2a-cli"]) expect(yes).toContain(tool);
      expect(yes).toContain("later scans");
      expect(yes).toContain("~/.opena2a/config.json");
    });

    it("say what is sent in one line, what each answer does and what comes back", () => {
      expect(before.filter((l) => l.startsWith("  Sharing sends, for each package: "))).toHaveLength(1);
      for (const start of ["  y: ", "  once: ", "  n: ", "  Enter: ", "  What comes back: "]) {
        expect(before.filter((l) => l.startsWith(start))).toHaveLength(1);
      }
    });

    it("are quoted line for line, with the question, in docs/use-cases/contribute-scans.md", () => {
      const doc = readFileSync(resolve(__dirname, "../../docs/use-cases/contribute-scans.md"), "utf8");
      const two = decideContribution({
        command: "audit",
        flag: undefined,
        saved: undefined,
        interactive: true,
        scanned: 2,
      }).lines.map((l) => l.text.trim());
      const quoted = [...two.filter((l) => l !== ""), `${SHARE_QUESTION} [y/N/${SHARE_WORDS.join("/")}]`];
      expect(doc).toContain(quoted.map((l) => `> ${l}`).join("\n>\n"));
      for (const after of [AFTER_YES, AFTER_ONCE, AFTER_ENTER]) expect(doc).toContain(`\`${after.trim()}\``);
    });

    it("use none of the words that claim more than the fields listed", () => {
      const text = [...before, AFTER_YES, AFTER_ONCE, AFTER_ENTER].join("\n");
      expect(text).not.toMatch(/anonym|prevents|guarantees|compliant/i);
    });
  });

  it("names the number of packages scanned", () => {
    const base = { command: "audit" as const, flag: undefined, saved: undefined, scanned: 3 };
    expect(decideContribution({ ...base, interactive: true }).lines[1].text).toBe(
      "  You just scanned 3 package(s) with no community trust data.",
    );
    expect(decideContribution({ ...base, interactive: false }).lines[1].text).toBe(
      "  3 package(s) scanned for the first time. Share with the community:",
    );
  });

  describe("the command printed when audit cannot ask (#230)", () => {
    const shareCommand = (file: string): string =>
      decideContribution({
        command: "audit",
        flag: undefined,
        saved: undefined,
        interactive: false,
        scanned: 1,
        file,
      }).lines[2].text;

    it("names the file audit read, as the user gave it", () => {
      expect(shareCommand("docs/demo/package.json")).toBe(
        "    ai-trust audit docs/demo/package.json --scan-missing --contribute",
      );
      expect(shareCommand("requirements/dev.txt")).toBe(
        "    ai-trust audit requirements/dev.txt --scan-missing --contribute",
      );
    });

    it("single-quotes a file name with shell syntax in it", () => {
      expect(shareCommand("my deps/package.json")).toBe(
        "    ai-trust audit 'my deps/package.json' --scan-missing --contribute",
      );
      expect(shareCommand("it's/requirements.txt")).toBe(
        "    ai-trust audit 'it'\\''s/requirements.txt' --scan-missing --contribute",
      );
      expect(shareCommand("$(id)/package.json")).toBe(
        "    ai-trust audit '$(id)/package.json' --scan-missing --contribute",
      );
    });

    it("prints a run of tabs and line breaks in a file name as one space and removes its other control characters", () => {
      expect(shareCommand("dev\u001b[2J\u009b31m\r\n\t/package.json")).toBe(
        "    ai-trust audit 'dev[2J31m /package.json' --scan-missing --contribute",
      );
    });
  });

  it("styles the lines as audit printed them", () => {
    const asked = decideContribution({ command: "audit", flag: undefined, saved: undefined, interactive: true, scanned: 1 });
    expect(asked.lines.map((l) => l.style)).toEqual([
      undefined, "bold", "gray", "gray", "gray", "gray", "gray", "gray", undefined,
    ]);
    const howTo = decideContribution({ command: "audit", flag: undefined, saved: undefined, interactive: false, scanned: 1 });
    expect(howTo.lines.map((l) => l.style)).toEqual([undefined, "gray", "cyan"]);
    const yes = decideContribution({ command: "audit", flag: undefined, saved: undefined, interactive: true, scanned: 1, answer: "yes" });
    expect(yes.lines.map((l) => l.style)).toEqual(["gray"]);
  });
});
