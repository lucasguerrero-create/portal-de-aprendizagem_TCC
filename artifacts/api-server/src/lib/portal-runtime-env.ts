const operatorOnlyPrefixes = [
  "PORTAL_STAGING_MYSQL_",
  "PORTAL_STAGING_CLOUD_SQL_",
  "PORTAL_TRANSFER_",
  "PORTAL_RETURN_",
  "PORTAL_RUNTIME_RECOVERY_",
  "PORTAL_BACKUP_PRODUCTION_",
  "PORTAL_REHEARSAL_",
  "GCP_PG_",
];

const nonRuntimeDatabaseVariables = [
  "MYSQL_HOST",
  "MYSQL_PORT",
  "MYSQL_DATABASE",
  "MYSQL_USER",
  "MYSQL_PASSWORD",
  "GCP_MYSQL_SSL_CA",
  "PORTAL_PG_CONNECTION_MODE",
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
  "PGOPTIONS",
  "PGSSLMODE",
  "PGSSLROOTCERT",
];

/** Remove operator, recovery, and staging DB settings from the normal production portal process. */
export function stripNonRuntimeDatabaseEnvironment(
  env: Record<string, string | undefined>,
): void {
  const recoveryRuntime =
    env.NODE_ENV === "production" &&
    env.PORTAL_DB_BACKEND === "postgres" &&
    env.PORTAL_PG_CONNECTION_MODE === "cloud-sql-auth-proxy";

  for (const key of Object.keys(env)) {
    const isRecoveryAppUrl =
      recoveryRuntime && key === "PORTAL_RUNTIME_RECOVERY_PG_URL";
    if (!isRecoveryAppUrl && operatorOnlyPrefixes.some(prefix => key.startsWith(prefix)))
      delete env[key];
  }
  for (const key of nonRuntimeDatabaseVariables) {
    if (recoveryRuntime && key === "PORTAL_PG_CONNECTION_MODE") continue;
    delete env[key];
  }
  if (recoveryRuntime) delete env.DATABASE_URL;
  if (env.PORTAL_DB_BACKEND === "mysql") {
    delete env.DATABASE_URL;
  } else {
    for (const key of Object.keys(env))
      if (key.startsWith("PORTAL_MYSQL_")) delete env[key];
  }
}
