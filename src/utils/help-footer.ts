/**
 * The "Telemetry:" block printed after the root `--help`.
 *
 * Two-bucket telemetry disclosure: --help names both consent rails, usage
 * telemetry (default on) and scan contribution (opt-in), so users see the
 * boundary without reading the privacy policy.
 *
 * The first line reports the usage telemetry state in effect for this
 * invocation, so the caller passes the state @opena2a/telemetry resolved (the
 * OPENA2A_TELEMETRY variable, then the saved choice, then the default) and
 * the variables that keep it off. DO_NOT_TRACK turns usage telemetry off as
 * well (src/telemetry/usage-gate.ts), and where it does, the line names it
 * and the step `unset DO_NOT_TRACK`. Each usage event carries the install ID
 * that `ai-trust telemetry status` prints, kept in the telemetry config file,
 * so the line names it and does not call the telemetry anonymous.
 *
 * The second line reports the saved contribution choice, the value
 * readContributeChoice() returns, in the words `ai-trust config contribute
 * status` prints, and gives the steps that change it. OPENA2A_TELEMETRY does
 * not change it.
 */

import type { UsageOffVariable } from "../telemetry/usage-gate.js";

const USAGE_TELEMETRY_ON =
  "Usage telemetry is on and each event carries a persistent install ID. Disable: OPENA2A_TELEMETRY=off";

// The variable only ever forces telemetry off and wins over the saved choice,
// so turning it back on takes both steps.
const ENABLE_STEPS = "unset OPENA2A_TELEMETRY and run ai-trust telemetry on";

/** True when DO_NOT_TRACK is one of the variables keeping usage telemetry off. */
function namesDoNotTrack(offVariables: readonly UsageOffVariable[]): boolean {
  return offVariables.includes("DO_NOT_TRACK");
}

/**
 * The steps that turn usage telemetry back on. They name DO_NOT_TRACK when it
 * keeps usage telemetry off, and OPENA2A_TELEMETRY beside it only when that
 * variable is set to off too.
 */
function enableSteps(offVariables: readonly UsageOffVariable[]): string {
  if (!namesDoNotTrack(offVariables)) return ENABLE_STEPS;
  return `${offVariables.map((name) => `unset ${name}`).join(", ")} and run ai-trust telemetry on`;
}

function usageTelemetryOff(offVariables: readonly UsageOffVariable[]): string {
  const state = namesDoNotTrack(offVariables)
    ? `Usage telemetry is off, kept off by ${offVariables.join(" and ")}.`
    : "Usage telemetry is off.";
  return `${state} Enable: ${enableSteps(offVariables)}`;
}

// The toggle hint the shared `telemetry status` renderer prints when usage
// telemetry is off. Its OPENA2A_TELEMETRY=on half cannot turn telemetry on.
const RENDERER_ENABLE_HINT = "'ai-trust telemetry on'  or  OPENA2A_TELEMETRY=on";

/**
 * Output of the `telemetry` subcommand with the renderer's off-state toggle
 * hint replaced by the steps the help footer gives for the variables that
 * keep usage telemetry off. Other output is returned unchanged.
 */
export function withEnableSteps(
  telemetryOutput: string,
  offVariables: readonly UsageOffVariable[] = [],
): string {
  return telemetryOutput.replace(RENDERER_ENABLE_HINT, enableSteps(offVariables));
}

// The headers the shared renderer prints for `telemetry on` and `telemetry
// off`. They name ai-trust alone, but the choice is saved in one config file
// that hackmyagent reads too.
const SHARED_SCOPE_HEADERS: ReadonlyArray<[string, string]> = [
  ["Telemetry enabled for ai-trust.", "Telemetry enabled for ai-trust and hackmyagent, which share the config file below."],
  ["Telemetry disabled for ai-trust.", "Telemetry disabled for ai-trust and hackmyagent, which share the config file below."],
];

/**
 * Output of `telemetry on` or `telemetry off` with the header naming every
 * tool the saved choice applies to, as `config contribute` names its own.
 * Other output is returned unchanged.
 */
export function withSharedScope(telemetryOutput: string): string {
  let out = telemetryOutput;
  for (const [header, scoped] of SHARED_SCOPE_HEADERS) out = out.replace(header, scoped);
  return out;
}

/**
 * Output of `telemetry on` when a variable still turns usage telemetry off,
 * built from the `telemetry status` output for that state: the header says
 * the saved choice is on and names each variable that keeps it off
 * (OPENA2A_TELEMETRY, DO_NOT_TRACK or both), and the toggle line names the
 * step that is left for each.
 */
export function onKeptOffByVariable(
  statusOutput: string,
  offVariables: readonly UsageOffVariable[] = ["OPENA2A_TELEMETRY"],
): string {
  const names = offVariables.join(" and ");
  const steps = offVariables.map((name) => `unset ${name}`).join(" and ");
  const lines = statusOutput.split("\n");
  lines[0] = `Telemetry saved as on for ai-trust, but ${names} ${offVariables.length > 1 ? "keep" : "keeps"} it off.`;
  return lines
    .map((line) => (line.includes(RENDERER_ENABLE_HINT) ? `  Enable: ${steps}` : line))
    .join("\n");
}

/**
 * The saved contribution choice in words: `config contribute status` prints
 * them after "Community contribution: ", and so does the help footer.
 */
export function describeContributeChoice(choice: boolean | undefined): string {
  if (choice === true) return "enabled";
  if (choice === false) return "disabled";
  return "not set (scan results are not shared)";
}

function contributionLine(choice: boolean | undefined): string {
  const state = `Community contribution: ${describeContributeChoice(choice)}.`;
  // `check --scan-path` scans a directory and shares nothing, so the line
  // says package scans.
  if (choice === true) {
    return `${state} Package scan results are shared with the OpenA2A Registry. Keep a scan's results on this machine: --no-contribute. Disable: ai-trust config contribute off`;
  }
  if (choice === false) {
    return `${state} Saved as off, so scan results are not shared. Enable: ai-trust config contribute on`;
  }
  return `${state} Enable: ai-trust config contribute on, or pass --contribute to check or audit for one scan`;
}

export function helpFooter(
  usageTelemetryEnabled: boolean,
  contributionChoice: boolean | undefined,
  offVariables: readonly UsageOffVariable[] = [],
): string {
  return `
Telemetry:
  ${usageTelemetryEnabled ? USAGE_TELEMETRY_ON : usageTelemetryOff(offVariables)}
  ${contributionLine(contributionChoice)}
`;
}
