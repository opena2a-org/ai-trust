/**
 * DO_NOT_TRACK turns usage telemetry off for the run.
 *
 * The installed @opena2a/telemetry reads one variable, OPENA2A_TELEMETRY,
 * inside `init`, and takes no option that turns it off. So `init` is run with
 * OPENA2A_TELEMETRY=off while DO_NOT_TRACK is set, and the variable is put
 * back as it was once `init` returns or throws. The SDK then holds "off" for
 * the run: no usage event is built or sent, and `status()` reports off.
 *
 * DO_NOT_TRACK only ever turns usage telemetry off. OPENA2A_TELEMETRY=on and a
 * saved `telemetry on` do not turn it back on while DO_NOT_TRACK is set.
 */

const DO_NOT_TRACK = "DO_NOT_TRACK";
const SDK_OPT_OUT = "OPENA2A_TELEMETRY";

/** A variable that can keep usage telemetry off. */
export type UsageOffVariable = typeof SDK_OPT_OUT | typeof DO_NOT_TRACK;

type Env = Record<string, string | undefined>;

/**
 * True when DO_NOT_TRACK asks for no tracking: set to anything other than an
 * empty value, `0`, `false` or `no`, read trimmed and without regard to case.
 */
export function doNotTrack(env: Env = process.env): boolean {
  const value = env[DO_NOT_TRACK];
  if (value === undefined) return false;
  const word = value.trim().toLowerCase();
  return word !== "" && word !== "0" && word !== "false" && word !== "no";
}

/** The spellings of OPENA2A_TELEMETRY that @opena2a/telemetry reads as off. */
function sdkOptOut(env: Env): boolean {
  const value = env[SDK_OPT_OUT];
  if (value === undefined) return false;
  const word = value.toLowerCase();
  return word === "off" || word === "0" || word === "false" || word === "no";
}

/**
 * The variables that keep usage telemetry off in this environment, whatever
 * choice is saved: OPENA2A_TELEMETRY first, then DO_NOT_TRACK. Empty when
 * neither does.
 */
export function usageOffVariables(env: Env = process.env): UsageOffVariable[] {
  const variables: UsageOffVariable[] = [];
  if (sdkOptOut(env)) variables.push(SDK_OPT_OUT);
  if (doNotTrack(env)) variables.push(DO_NOT_TRACK);
  return variables;
}

/**
 * Runs `init`, the call that starts the usage SDK. While DO_NOT_TRACK is set,
 * `init` runs with OPENA2A_TELEMETRY=off, and the variable is given its old
 * value back (or removed, when it was not set) after `init` returns or throws.
 */
export async function initHonouringDoNotTrack<T>(
  init: () => T | Promise<T>,
  env: Env = process.env,
): Promise<T> {
  if (!doNotTrack(env)) return await init();
  const wasSet = Object.prototype.hasOwnProperty.call(env, SDK_OPT_OUT);
  const before = env[SDK_OPT_OUT];
  env[SDK_OPT_OUT] = "off";
  try {
    return await init();
  } finally {
    if (wasSet && before !== undefined) env[SDK_OPT_OUT] = before;
    else delete env[SDK_OPT_OUT];
  }
}
