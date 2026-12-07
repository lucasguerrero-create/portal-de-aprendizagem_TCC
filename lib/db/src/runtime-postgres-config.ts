type RuntimeEnvironment = Record<string, string | undefined>;

export const PORTAL_RUNTIME_RECOVERY_DATABASE = "one_training_portal_rollback";
export const PORTAL_RUNTIME_RECOVERY_REHEARSAL_DATABASE_ENV =
  "PORTAL_RUNTIME_RECOVERY_REHEARSAL_DATABASE";
export const PORTAL_RUNTIME_RECOVERY_PROXY_PORT = 5433;
export const PORTAL_POSTGRES_CONNECTION_MODES = ["managed", "cloud-sql-auth-proxy"] as const;

/**
 * Selects the PostgreSQL connection explicitly. The managed Replit URL remains
 * the default; recovery mode is opt-in and never falls back to it.
 */
export function portalPostgresConnectionString(env: RuntimeEnvironment): string {
  const mode = env.PORTAL_PG_CONNECTION_MODE ?? "managed";

  if (mode === "managed") {
    if (!env.DATABASE_URL) {
      throw new Error("DATABASE_URL must be set for the managed PostgreSQL connection.");
    }
    return env.DATABASE_URL;
  }

  if (mode !== "cloud-sql-auth-proxy") {
    throw new Error("PORTAL_PG_CONNECTION_MODE must be managed or cloud-sql-auth-proxy.");
  }

  const connectionString = env.PORTAL_RUNTIME_RECOVERY_PG_URL;
  if (!connectionString) {
    throw new Error("Recovery mode requires PORTAL_RUNTIME_RECOVERY_PG_URL.");
  }
  const rehearsalDatabase = env[PORTAL_RUNTIME_RECOVERY_REHEARSAL_DATABASE_ENV];
  const expectedDatabase = rehearsalDatabase ?? PORTAL_RUNTIME_RECOVERY_DATABASE;
  const isSafeRehearsalDatabase =
    rehearsalDatabase !== undefined &&
    env.NODE_ENV !== "production" &&
    /^one_portal_rollback_rehearsal_[a-z0-9_]+$/.test(rehearsalDatabase);
  const expectedUsername = isSafeRehearsalDatabase
    ? "one_portal_rehearsal_app"
    : "one_portal_recovery_app";

  try {
    const url = new URL(connectionString);
    const database = decodeURIComponent(url.pathname.slice(1));
    const username = decodeURIComponent(url.username);
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== "127.0.0.1" ||
      url.port !== String(PORTAL_RUNTIME_RECOVERY_PROXY_PORT) ||
      database !== expectedDatabase ||
      username !== expectedUsername ||
      (rehearsalDatabase !== undefined && !isSafeRehearsalDatabase) ||
      !url.password ||
      url.search !== "" ||
      url.hash !== ""
    ) {
      throw new Error("invalid");
    }
  } catch {
    throw new Error(
      "Recovery URL must target the local Cloud SQL Auth Proxy and a separate application login.",
    );
  }

  return connectionString;
}
