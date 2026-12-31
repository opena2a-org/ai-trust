/**
 * `ai-trust --json telemetry [on|off|status]`: the usage telemetry state the
 * text output shows, as one JSON object on stdout.
 */

import type { Status } from "@opena2a/telemetry";
import type { UsageOffVariable } from "../telemetry/usage-gate.js";

export interface TelemetryJson {
  tool: string;
  /** Whether usage telemetry is on for this invocation. */
  enabled: boolean;
  installId: string;
  configPath: string;
  policyUrl: string;
  /**
   * Set when `telemetry on` saved the choice but a variable still keeps usage
   * telemetry off: OPENA2A_TELEMETRY when it is set to off, and DO_NOT_TRACK
   * when it is the reason.
   */
  keptOffBy?: UsageOffVariable;
}

export function telemetryJson(
  tool: string,
  status: Status,
  keptOffBy?: UsageOffVariable,
): TelemetryJson {
  return {
    tool,
    enabled: status.enabled,
    installId: status.installId,
    configPath: status.configPath,
    policyUrl: status.policyURL,
    ...(keptOffBy !== undefined ? { keptOffBy } : {}),
  };
}

/** The `--json` answer to an action `telemetry` does not know. */
export function unknownTelemetryActionJson(tool: string, action: string): { error: string } {
  return { error: `Unknown action '${action}'. Use: ${tool} telemetry on | off | status` };
}
