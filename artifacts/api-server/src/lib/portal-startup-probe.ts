import { TLSSocket } from "node:tls";
import { safeMysqlError } from "@workspace/db/mysql-config";

type Environment = Record<string, string | undefined>;
type Row = Record<string, unknown>;

/** Minimal surface of a mysql2 promise pool connection used by the probe. */
export type StartupProbeConnection = {
  query(sql: string): Promise<[unknown, unknown]>;
  release(): void;
  connection?: { stream?: unknown };
};

/**
 * One-time, read-only identity/TLS probe for the published runtime.
 * Output carries only backend, database, account name, TLS status and a safe
 * error code: never host, IP, credentials, CA, or business rows.
 */
export async function probePublishedRuntime(
  env: Environment,
  backend: string,
  getConnection: (() => Promise<StartupProbeConnection>) | undefined,
) {
  const base = {
    event: "portal_startup_probe",
    probeVersion: "startup-v1",
    environment: env.NODE_ENV,
    backend,
    maintenanceMode: ["1", "true", "on"].includes(env.PORTAL_MAINTENANCE_MODE?.trim().toLowerCase() ?? ""),
    readOnly: true,
  };
  if (backend !== "mysql" || !getConnection) return { ...base, status: "skipped" as const };
  const expectedDatabase = env.NODE_ENV === "production"
    ? env.PORTAL_MYSQL_DATABASE
    : env.PORTAL_STAGING_MYSQL_DATABASE;
  const expectedServerName = (env.NODE_ENV === "production"
    ? env.PORTAL_MYSQL_TLS_SERVER_NAME : env.PORTAL_STAGING_MYSQL_TLS_SERVER_NAME)?.trim().toLowerCase();
  let connection: StartupProbeConnection | undefined;
  let inTransaction = false;
  let phase = "connect";
  try {
    connection = await getConnection();
    phase = "start-read-only-transaction";
    await connection.query("START TRANSACTION READ ONLY");
    inTransaction = true;
    phase = "identity";
    const [identityRows] = await connection.query(
      "SELECT DATABASE() AS database_name, CURRENT_USER() AS current_account");
    const identity = (identityRows as Row[])[0] ?? {};
    phase = "tls-status";
    const [tlsRows] = await connection.query(
      "SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher', 'Ssl_version')");
    const status = Object.fromEntries((tlsRows as Array<{ Variable_name: string; Value: string }>)
      .map(row => [row.Variable_name, row.Value]));
    const socket = connection.connection?.stream;
    const tlsSocket = socket instanceof TLSSocket ? socket : undefined;
    const servername = String((tlsSocket as unknown as { servername?: unknown } | undefined)?.servername ?? "").toLowerCase();
    const tls = {
      negotiated: Boolean(status.Ssl_cipher),
      version: typeof status.Ssl_version === "string" ? status.Ssl_version : null,
      certificateAuthorized: Boolean(tlsSocket?.authorized && !tlsSocket.authorizationError),
      hostnameMatchesConfigured: Boolean(expectedServerName) && servername === expectedServerName,
    };
    const databaseMatches = identity.database_name === expectedDatabase;
    const passed = databaseMatches && tls.negotiated && tls.certificateAuthorized && tls.hostnameMatchesConfigured;
    return {
      ...base,
      status: passed ? "passed" as const : "failed" as const,
      database: typeof identity.database_name === "string" ? identity.database_name : null,
      databaseMatches,
      currentAccount: typeof identity.current_account === "string" ? identity.current_account : null,
      tls,
    };
  } catch (error) {
    return { ...base, status: "failed" as const, phase, code: safeMysqlError(error, env).code };
  } finally {
    if (connection && inTransaction) await connection.query("ROLLBACK").catch(() => undefined);
    connection?.release();
  }
}
