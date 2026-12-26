// DO_NOT_TRACK turns usage telemetry off (src/telemetry/usage-gate.ts), and a
// machine that runs the suite may have it set. The tests start the CLI with a
// copy of this process's environment and read the usage telemetry state that
// follows from OPENA2A_TELEMETRY and the saved choice, so the variable is
// removed here. A test about DO_NOT_TRACK sets it for the run it starts.
delete process.env.DO_NOT_TRACK;
