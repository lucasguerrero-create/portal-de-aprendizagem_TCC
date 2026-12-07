import { createPool, type Pool, type PoolOptions } from "mysql2/promise";
import { normalizeMysqlCa } from "./mysql-ca";
export { normalizeMysqlCa, InvalidMysqlCaError } from "./mysql-ca";

const REQUIRED_DATABASE = "lms_ensinamentos";
const REQUIRED_ENV_VARS = [
  "MYSQL_HOST",
  "MYSQL_PORT",
  "MYSQL_DATABASE",
  "MYSQL_USER",
  "MYSQL_PASSWORD",
] as const;

type MysqlEnvironment = Record<string, string | undefined>;

export type MysqlConfiguration =
  | { status: "configured"; options: PoolOptions }
  | { status: "not_configured" }
  | { status: "invalid_configuration" };

export type MysqlCheckResult =
  | { status: "connected" }
  | { status: "not_configured" }
  | { status: "invalid_configuration" }
  | {
      status: "connection_failed";
      reason: "tls" | "network" | "authentication" | "unknown";
    };

function safeFailureReason(error: unknown): "tls" | "network" | "authentication" | "unknown" {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? (error as { code?: unknown }).code
      : undefined;

  if (
    code === "HANDSHAKE_SSL_ERROR" ||
    code === "HANDSHAKE_NO_SSL_SUPPORT" ||
    code === "CERT_HAS_EXPIRED" ||
    code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    code === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    code === "ERR_TLS_CERT_ALTNAME_INVALID"
  ) {
    return "tls";
  }
  if (
    code === "ETIMEDOUT" ||
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "ENOTFOUND" ||
    code === "EHOSTUNREACH"
  ) {
    return "network";
  }
  if (code === "ER_ACCESS_DENIED_ERROR") {
    return "authentication";
  }
  return "unknown";
}

export function readMysqlConfiguration(
  env: MysqlEnvironment = process.env,
): MysqlConfiguration {
  const values = Object.fromEntries(
    REQUIRED_ENV_VARS.map((key) => [key, env[key]]),
  ) as Record<(typeof REQUIRED_ENV_VARS)[number], string | undefined>;

  if (REQUIRED_ENV_VARS.some((key) => !values[key]?.trim())) {
    return { status: "not_configured" };
  }

  const portText = values.MYSQL_PORT!.trim();
  if (!/^\d+$/.test(portText)) {
    return { status: "invalid_configuration" };
  }

  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { status: "invalid_configuration" };
  }

  if (values.MYSQL_DATABASE!.trim() !== REQUIRED_DATABASE) {
    return { status: "invalid_configuration" };
  }

  let sslCa: string;
  try {
    sslCa = normalizeMysqlCa(env.GCP_MYSQL_SSL_CA ?? "");
  } catch {
    return { status: "invalid_configuration" };
  }

  const options: PoolOptions = {
    host: values.MYSQL_HOST!.trim(),
    port,
    database: REQUIRED_DATABASE,
    user: values.MYSQL_USER!,
    password: values.MYSQL_PASSWORD!,
    connectionLimit: 2,
    connectTimeout: 5_000,
    ssl: { ca: sslCa, rejectUnauthorized: true },
  };

  return { status: "configured", options };
}

export async function checkMysqlConnection(
  pool: Pick<Pool, "query"> | null,
  configuration: MysqlConfiguration,
): Promise<MysqlCheckResult> {
  if (configuration.status !== "configured") {
    return { status: configuration.status };
  }
  if (!pool) {
    return { status: "connection_failed", reason: "unknown" };
  }

  try {
    await pool.query("SELECT 1 AS connected");
    return { status: "connected" };
  } catch (error) {
    // Driver errors may contain connection details; never expose or log them.
    return { status: "connection_failed", reason: safeFailureReason(error) };
  }
}

const mysqlConfiguration = readMysqlConfiguration();
export const mysqlPool: Pool | null =
  mysqlConfiguration.status === "configured"
    ? createPool(mysqlConfiguration.options)
    : null;

export function verifyMysqlConnection(): Promise<MysqlCheckResult> {
  return checkMysqlConnection(mysqlPool, mysqlConfiguration);
}
