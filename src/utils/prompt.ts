/**
 * Interactive prompt utility for terminal input.
 */

import { createInterface } from "node:readline";

/**
 * Ask a yes/no question. Returns true for yes, false for no; Enter gives
 * the default. In non-interactive mode (no TTY), returns the default value.
 *
 * With `words`, the question takes each of those replies as well, and the
 * result names the reply: "yes" for y or yes, "no" for n or no, the word
 * itself, or "" for Enter, for any other reply and without a TTY. The caller
 * decides what "" does; `defaultYes` then only picks the capital letter of
 * the suffix, which lists the words after it: [y/N/once].
 */
export async function confirm(question: string, defaultYes?: boolean): Promise<boolean>;
export async function confirm<W extends string>(
  question: string,
  defaultYes: boolean,
  words: readonly W[]
): Promise<"yes" | "no" | W | "">;
export async function confirm(
  question: string,
  defaultYes = true,
  words?: readonly string[]
): Promise<boolean | string> {
  if (!process.stdin.isTTY) {
    return words ? "" : defaultYes;
  }

  const letters = defaultYes ? "Y/n" : "y/N";
  const suffix = `[${[letters, ...(words ?? [])].join("/")}]`;
  const rl = createInterface({
    input: process.stdin,
    output: process.stderr, // Use stderr so stdout stays clean for JSON/piping
  });

  return new Promise((resolve) => {
    rl.question(`${question} ${suffix} `, (answer) => {
      rl.close();
      const trimmed = answer.trim().toLowerCase();
      const yes = trimmed === "y" || trimmed === "yes";
      if (!words) {
        resolve(trimmed === "" ? defaultYes : yes);
      } else if (yes) {
        resolve("yes");
      } else if (trimmed === "n" || trimmed === "no") {
        resolve("no");
      } else {
        resolve(words.includes(trimmed) ? trimmed : "");
      }
    });
  });
}
