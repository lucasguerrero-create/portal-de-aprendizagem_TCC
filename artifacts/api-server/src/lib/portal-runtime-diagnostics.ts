import { sql } from "drizzle-orm";
import mysql, { type Connection, type PoolOptions } from "mysql2/promise";
import { databaseBackend, db, pool as primaryPool } from "@workspace/db";
import { portalMysqlOptions, safeMysqlError } from "@workspace/db/mysql-config";
import type { RuntimeProbe } from "@workspace/api-zod";
import { objectStorageClient } from "./objectStorage";
import { openCloudSqlStagingConnection } from "./cloud-sql-staging-connector";

type Environment = Record<string, string | undefined>;
type DiagnosticConnection = Pick<Connection, "query" | "destroy">;
const elapsed = (start: number) => Math.round(performance.now() - start);
export function diagnosticConfiguration(env: Environment): Record<string, boolean> {
  const keys = ["DATABASE_URL", "SESSION_SECRET",
    "PORTAL_PG_CONNECTION_MODE", "PORTAL_RUNTIME_RECOVERY_PG_URL",
    "PORTAL_MYSQL_HOST", "PORTAL_MYSQL_PORT",
    "PORTAL_MYSQL_DATABASE", "PORTAL_MYSQL_TLS_SERVER_NAME", "PORTAL_MYSQL_USER",
    "PORTAL_MYSQL_PASSWORD", "PRIVATE_OBJECT_DIR", "DEFAULT_OBJECT_STORAGE_BUCKET_ID"];
  const stagingKeys = ["PORTAL_STAGING_MYSQL_HOST", "PORTAL_STAGING_MYSQL_PORT",
    "PORTAL_STAGING_MYSQL_DATABASE", "PORTAL_STAGING_MYSQL_TLS_SERVER_NAME",
    "PORTAL_STAGING_MYSQL_USER", "PORTAL_STAGING_MYSQL_PASSWORD"];
  const stagingIsAllowed = env.NODE_ENV === "development";
  return { ...Object.fromEntries(keys.map(key => [key, Boolean(env[key]?.trim())])),
    ...Object.fromEntries(stagingKeys.map(key => [key, stagingIsAllowed && Boolean(env[key]?.trim())])),
    STAGING_CA: stagingIsAllowed && Boolean(env[env.PORTAL_STAGING_MYSQL_CA_SECRET || "PORTAL_STAGING_MYSQL_CA"]?.trim()),
    STAGING_CONNECTOR_ENABLED: stagingIsAllowed && env.PORTAL_STAGING_MYSQL_CONNECTION_MODE === "cloud-sql-connector",
    STAGING_CONNECTOR_INSTANCE: stagingIsAllowed && Boolean(env.PORTAL_STAGING_MYSQL_INSTANCE_CONNECTION_NAME?.trim()),
    STAGING_CONNECTOR_CREDENTIALS: stagingIsAllowed && Boolean(env.PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON?.trim()),
    PRODUCTION_CA: Boolean(env[env.PORTAL_MYSQL_CA_SECRET || "PORTAL_MYSQL_CA"]?.trim()),
    POSTGRES_SELECTED: String(databaseBackend) === "postgres",
    POSTGRES_RECOVERY_SELECTED: env.PORTAL_PG_CONNECTION_MODE === "cloud-sql-auth-proxy",
    POSTGRES_RECOVERY_URL_CONFIGURED: Boolean(env.PORTAL_RUNTIME_RECOVERY_PG_URL?.trim()),
    MYSQL_PRIMARY_SELECTED: String(databaseBackend) === "mysql",
  };
}
type MysqlDiagnosticRow = Record<string, unknown>;
export async function probeMysqlPrimary(
  env: Environment,
  query: (statement: string) => Promise<MysqlDiagnosticRow[]>,
): Promise<RuntimeProbe> {
  const start = performance.now();
  const expectedDatabase = env.NODE_ENV === "production" ? env.PORTAL_MYSQL_DATABASE :
    env.NODE_ENV === "development" ? env.PORTAL_STAGING_MYSQL_DATABASE : undefined;
  if (!expectedDatabase) return { status: "failed", backend: "mysql", readOnly: true,
    durationMs: elapsed(start), message: "Ambiente MySQL principal não autorizado." };
  try {
    const identityRows = await query("SELECT 1 AS connected, DATABASE() AS name");
    const identity = identityRows[0] as { connected?: unknown; name?: unknown } | undefined;
    if (identity?.connected !== 1 || identity.name !== expectedDatabase)
      throw new Error("Identidade do banco principal divergente.");
    const tlsRows = await query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
    if (!(tlsRows[0] as { Value?: unknown } | undefined)?.Value)
      throw new Error("TLS não negociado.");
    return { status: "connected", backend: "mysql", compatibilitySchemaReady: true,
      readOnly: true, tlsVerified: true, identityVerified: true, durationMs: elapsed(start) };
  } catch {
    return { status: "failed", backend: "mysql", readOnly: true, tlsVerified: false,
      identityVerified: false, durationMs: elapsed(start),
      message: "Não foi possível confirmar conexão, identidade e TLS do banco MySQL principal." };
  }
}
export async function probePrimary(): Promise<RuntimeProbe> {
  const start = performance.now();
  const backend: string = databaseBackend;
  if (backend === "mysql") {
    const query = async (statement: string) => {
      const mysqlPool = primaryPool as unknown as {
        query(sql: string): Promise<[MysqlDiagnosticRow[], unknown]>;
      };
      const [rows] = await mysqlPool.query(statement);
      return rows;
    };
    return probeMysqlPrimary(process.env, query);
  }
  if (backend !== "postgres") return { status: "unexpected_backend", backend, readOnly: true, durationMs: elapsed(start) };
  try {
    // The selected driver, not an environment string, attests the backend.
    const result = await db.execute(sql`SELECT COUNT(*) AS n FROM information_schema.columns
      WHERE table_schema='public' AND table_name='one_enrollments' AND column_name='invitation_sending_at'`);
    const rows = (result as unknown as { rows: Array<{ n: string | number }> }).rows;
    return { status: "connected", backend, compatibilitySchemaReady: Number(rows[0].n) === 1,
      readOnly: true, durationMs: elapsed(start) };
  } catch {
    return { status: "failed", backend, readOnly: true, durationMs: elapsed(start),
      message: "Não foi possível verificar a conexão principal." };
  }
}
export async function probeStaging(
  env: Environment,
  connect: (options: PoolOptions) => Promise<DiagnosticConnection> = mysql.createConnection,
  connectWithConnector: typeof openCloudSqlStagingConnection = openCloudSqlStagingConnection,
): Promise<RuntimeProbe> {
  const start = performance.now();
  if (env.NODE_ENV !== "development")
    return { status: "not_configured", readOnly: true, durationMs: elapsed(start) };
  let connection: DiagnosticConnection | undefined;
  let closeConnector = () => {};
  try {
    const mode = env.PORTAL_STAGING_MYSQL_CONNECTION_MODE;
    if (mode === "cloud-sql-connector") {
      const opened = await connectWithConnector(env);
      connection = opened.connection;
      closeConnector = opened.closeConnector;
    } else if (mode === undefined || mode === "" || mode === "direct") {
      const options = portalMysqlOptions(env, "PORTAL_STAGING_MYSQL");
      connection = await connect(options);
    } else {
      throw new Error("Modo de conexão de staging não autorizado.");
    }
    await connection.query({ sql: "START TRANSACTION READ ONLY", timeout: 5000 });
    const [rows] = await connection.query({ sql: "SELECT 1 AS connected, DATABASE() AS name", timeout: 5000 });
    const result = rows as Array<{ connected: number; name: string }>;
    if (result[0]?.connected !== 1 || result[0]?.name !== env.PORTAL_STAGING_MYSQL_DATABASE)
      throw new Error("Identidade do destino de diagnóstico divergente.");
    const [tls] = await connection.query({ sql: "SHOW SESSION STATUS LIKE 'Ssl_cipher'", timeout: 5000 });
    if (!(tls as Array<{ Value: string }>)[0]?.Value) throw new Error("TLS não negociado.");
    if (mode === "cloud-sql-connector") {
      await connection.query({ sql: "SELECT name FROM one_portal_locks LIMIT 0", timeout: 5000 });
      await connection.query({ sql: "SELECT id FROM one_departments LIMIT 0", timeout: 5000 });
    }
    await connection.query({ sql: "ROLLBACK", timeout: 5000 });
    return { status: "connected", readOnly: true, tlsVerified: true, identityVerified: true, durationMs: elapsed(start) };
  } catch (error) {
    return { status: "failed", readOnly: true, tlsVerified: false, identityVerified: false,
      durationMs: elapsed(start), ...safeMysqlError(error, env) };
  } finally {
    connection?.destroy();
    closeConnector();
  }
}
export async function probeStorage(env: Environment): Promise<RuntimeProbe> {
  const start = performance.now();
  const match = /^\/([^/]+)\/(.+)$/.exec(env.PRIVATE_OBJECT_DIR || "");
  if (!match) return { status: "not_configured", readOnly: true, durationMs: elapsed(start) };
  try {
    const [files] = await objectStorageClient.bucket(match[1]).getFiles({
      prefix: `${match[2].replace(/\/$/, "")}/`, maxResults: 3, autoPaginate: false,
    });
    let bytesRead = 0;
    for (const file of files) {
      const [metadata] = await file.getMetadata();
      if (Number(metadata.size) > 0) {
        const stream = file.createReadStream({ start: 0, end: 0, validation: false });
        const timer = setTimeout(() => stream.destroy(new Error("Read timeout")), 5000);
        try { for await (const chunk of stream) bytesRead += Buffer.byteLength(chunk); }
        finally { clearTimeout(timer); stream.destroy(); }
      }
    }
    return { status: files.length ? "readable" : "empty", readOnly: true,
      objectsRead: files.length, bytesRead, durationMs: elapsed(start) };
  } catch {
    return { status: "failed", readOnly: true, durationMs: elapsed(start),
      message: "Não foi possível confirmar leitura do App Storage; nenhum arquivo foi alterado." };
  }
}
async function bounded(probe: Promise<RuntimeProbe>, ms = 15000): Promise<RuntimeProbe> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([probe, new Promise<RuntimeProbe>(resolve => {
      timer = setTimeout(() => resolve({ status: "failed", readOnly: true, durationMs: ms,
        code: "DIAGNOSTIC_TIMEOUT", message: "Diagnóstico excedeu o limite de tempo." }), ms);
    })]);
  } finally { clearTimeout(timer); }
}
type RuntimeDiagnosticDependencies = {
  primary: () => Promise<RuntimeProbe>;
  staging: (env: Environment) => Promise<RuntimeProbe>;
  storage: (env: Environment) => Promise<RuntimeProbe>;
};
export async function runtimeDiagnostics(
  env: Environment = process.env,
  overrides: Partial<RuntimeDiagnosticDependencies> = {},
) {
  const runPrimary = overrides.primary ?? probePrimary;
  const runStaging = overrides.staging ?? probeStaging;
  const runStorage = overrides.storage ?? probeStorage;
  const stagingProbe: Promise<RuntimeProbe> = env.NODE_ENV === "development"
    ? bounded(runStaging(env), 30000)
    : Promise.resolve({ status: "not_configured", readOnly: true, durationMs: 0 });
  const [primary, staging, storage] = await Promise.all([
    bounded(runPrimary()), stagingProbe, bounded(runStorage(env)),
  ]);
  return { data: {
    diagnosticVersion: "portal-runtime-v1", checkedAt: new Date().toISOString(),
    environment: env.NODE_ENV === "production" ? "production" as const :
      env.NODE_ENV === "development" ? "development" as const : "other" as const,
    configuration: diagnosticConfiguration(env), primary, staging, storage,
  } };
}
