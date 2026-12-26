/**
 * The words of a `--no-registry` run, shared by `check`, `audit` and the
 * audit report.
 *
 * On such a run no request goes to the OpenA2A Registry: no lookup of a
 * package name, no batch of a dependency file's names, no narrative read, no
 * scan ping, no scan summary and no published scan. A package is still
 * downloaded from its package index (npm or PyPI), since the scan needs the
 * files. Usage telemetry is a separate switch (`ai-trust telemetry off`).
 */

/** What a report says where it would say the registry has no data. */
export const REGISTRY_NOT_ASKED = "Registry not asked";

/** The stderr line of a `check` or `audit` run with `--no-registry`. */
export const REGISTRY_NOT_ASKED_LINE = `${REGISTRY_NOT_ASKED} (--no-registry).`;

/** The stderr line of a run given both `--no-registry` and `--contribute`. */
export const NO_REGISTRY_WINS_LINE =
  "  Note: --contribute is ignored: --no-registry wins, and nothing is shared with the registry on this run.";
