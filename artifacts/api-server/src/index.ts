import { logger } from "./lib/logger";
import { automaticBootstrapAllowed } from "./lib/portal-startup";
import { stripNonRuntimeDatabaseEnvironment } from "./lib/portal-runtime-env";

if (process.env.NODE_ENV === "production")
  stripNonRuntimeDatabaseEnvironment(process.env);

const { default: app } = await import("./app");

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

if (automaticBootstrapAllowed(process.env)) {
  const { provisionInitialPortalAdmin } = await import("./lib/portal-initial-admin");
  await provisionInitialPortalAdmin();
}
app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  void import("./lib/portal-deadline-reminders").then(({ startTrainingDeadlineReminderScheduler }) => {
    startTrainingDeadlineReminderScheduler();
  }).catch(() => {
    logger.error({ phase: "training_deadline_reminder_startup" }, "Training deadline reminder scheduler could not start");
  });
  if (process.env.NODE_ENV === "production") void logStartupProbe();
});

/** Evidence of the effective runtime in the deployment logs; never blocks or stops the server. */
async function logStartupProbe() {
  try {
    const { databaseBackend, pool } = await import("@workspace/db");
    const { probePublishedRuntime } = await import("./lib/portal-startup-probe");
    const backend: string = databaseBackend;
    const getConnection = backend === "mysql"
      ? () => (pool as unknown as { getConnection(): Promise<import("./lib/portal-startup-probe").StartupProbeConnection> }).getConnection()
      : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      probePublishedRuntime(process.env, backend, getConnection),
      new Promise<{ event: string; status: "failed"; code: string }>(resolve => {
        timer = setTimeout(() => resolve({ event: "portal_startup_probe", status: "failed", code: "STARTUP_PROBE_TIMEOUT" }), 15000);
      }),
    ]).finally(() => clearTimeout(timer));
    if (result.status === "failed") logger.error({ portalStartupProbe: result }, "Portal startup probe failed");
    else logger.info({ portalStartupProbe: result }, "Portal startup probe");
  } catch {
    logger.error({ portalStartupProbe: { event: "portal_startup_probe", status: "failed", code: "STARTUP_PROBE_ERROR" } },
      "Portal startup probe failed");
  }
}
