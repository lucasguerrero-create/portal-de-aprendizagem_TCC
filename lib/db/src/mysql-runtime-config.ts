import { connect, isIP } from "node:net";
import type { PoolOptions } from "mysql2/promise";
import { normalizeMysqlCa } from "./mysql-ca";

type Environment = Record<string, string | undefined>;
export const STAGING_DATABASE = "one_training_portal_staging";

/** Independent application configuration. Never falls back to MYSQL_USER/PASSWORD. */
export function portalMysqlOptions(env: Environment, prefix = "PORTAL_MYSQL"): PoolOptions {
  const value = (key: string) => env[`${prefix}_${key}`];
  const database = value("DATABASE")?.trim();
  const host = value("HOST")?.trim();
  const portText = value("PORT")?.trim();
  const user = value("USER");
  const password = value("PASSWORD");
  const serverName = value("TLS_SERVER_NAME")?.trim() || host;
  const caKey = value("CA_SECRET") || `${prefix}_CA`;
  const allowedDatabases = prefix === "PORTAL_STAGING_MYSQL"
    ? [STAGING_DATABASE]
    : ["lms_ensinamentos"];
  if (!host || !portText || !/^\d+$/.test(portText) ||
      !user || !password || !serverName ||
      !allowedDatabases.includes(database ?? "") ||
      !/^[A-Z][A-Z0-9_]*$/.test(caKey) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(serverName) || isIP(serverName)) {
    throw new Error("Configuração MySQL do portal incompleta ou inválida; exige o banco autorizado para o ambiente e identidade TLS DNS explícita.");
  }
  const port = Number(portText);
  if (port < 1 || port > 65535) throw new Error("Porta MySQL do portal inválida.");
  const ca = normalizeMysqlCa(env[caKey] ?? "");
  return {
    host: serverName, port, database, user, password,
    // mysql2 uses `host` for SNI and certificate identity. A separate socket
    // permits an IP transport without disabling hostname verification.
    ...(serverName !== host ? { stream: () => connect({ host, port }) } : {}),
    ssl: { ca, rejectUnauthorized: true, verifyIdentity: true },
    timezone: "Z", connectionLimit: 12, connectTimeout: 10000,
    multipleStatements: false,
  };
}

export function safeMysqlError(error: unknown, env: Environment = process.env) {
  const e = error as { code?: unknown; message?: unknown };
  const code = typeof e?.code === "string" && /^[A-Z0-9_]+$/.test(e.code) ? e.code : "UNKNOWN";
  let message = typeof e?.message === "string" ? e.message : "Falha de conexão MySQL.";
  const sensitive = Object.entries(env).filter(([key, value]) =>
    value && /(PASSWORD|USER|HOST|TLS_SERVER_NAME|URL|CREDENTIALS|PRIVATE_KEY|TOKEN|JSON)$/.test(key))
    .map(([, value]) => value!).sort((a, b) => b.length - a.length);
  for (const value of sensitive) message = message.split(value).join("[oculto]");
  message = message.replace(/(?:\d{1,3}\.){3}\d{1,3}/g, "[IP oculto]")
    .replace(/DNS:[^,\s]+/g, "DNS:[oculto]").replace(/CN\s*[:=]\s*[^,\n]+/gi, "CN=[oculto]");
  return { code, message: message.slice(0, 800) };
}
