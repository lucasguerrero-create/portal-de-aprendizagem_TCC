import assert from "node:assert/strict";
import test from "node:test";
import { stripNonRuntimeDatabaseEnvironment } from "./portal-runtime-env";

test("production process keeps only its active app database configuration", () => {
  const env: Record<string, string | undefined> = {
    NODE_ENV: "production",
    PORTAL_DB_BACKEND: "postgres",
    DATABASE_URL: "postgresql://active-primary",
    PGHOST: "legacy-host",
    PGPASSWORD: "legacy-password",
    PORTAL_MYSQL_USER: "production-app-user",
    PORTAL_MYSQL_PASSWORD: "production-app-password",
    PORTAL_MYSQL_CA: "production-ca",
    PORTAL_STAGING_MYSQL_USER: "staging-user",
    PORTAL_STAGING_MYSQL_PASSWORD: "staging-password",
    GCP_MYSQL_SSL_CA: "staging-ca",
    PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON: "connector-json",
    PORTAL_TRANSFER_MYSQL_URL: "transfer-url",
    PORTAL_RETURN_PG_URL: "return-url",
    PORTAL_RUNTIME_RECOVERY_PG_URL: "recovery-url",
    PORTAL_REHEARSAL_APP_PG_URL: "rehearsal-url",
    GCP_PG_PASSWORD: "legacy-password",
    MYSQL_USER: "legacy-mysql-user",
    MYSQL_PASSWORD: "legacy-mysql-password",
    SESSION_SECRET: "session-secret",
  };

  stripNonRuntimeDatabaseEnvironment(env);

  assert.equal(env.PORTAL_DB_BACKEND, "postgres");
  assert.equal(env.DATABASE_URL, "postgresql://active-primary");
  assert.equal(env.PORTAL_MYSQL_USER, undefined);
  assert.equal(env.PORTAL_MYSQL_PASSWORD, undefined);
  assert.equal(env.PORTAL_MYSQL_CA, undefined);
  assert.equal(env.SESSION_SECRET, "session-secret");
  for (const key of [
    "PORTAL_STAGING_MYSQL_USER", "PORTAL_STAGING_MYSQL_PASSWORD",
    "GCP_MYSQL_SSL_CA", "PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON", "PORTAL_TRANSFER_MYSQL_URL",
    "PORTAL_RETURN_PG_URL", "PORTAL_RUNTIME_RECOVERY_PG_URL",
    "PORTAL_REHEARSAL_APP_PG_URL", "GCP_PG_PASSWORD", "MYSQL_USER", "MYSQL_PASSWORD",
    "PGHOST", "PGPASSWORD",
  ]) assert.equal(env[key], undefined, `${key} must not reach the normal portal process`);
});

test("after cutover, MySQL runtime removes PostgreSQL credentials and keeps only app MySQL", () => {
  const env: Record<string, string | undefined> = {
    NODE_ENV: "production",
    PORTAL_DB_BACKEND: "mysql",
    DATABASE_URL: "postgresql://old-primary",
    PGHOST: "old-postgres-host",
    PGPASSWORD: "old-postgres-password",
    PORTAL_MYSQL_USER: "production-app-user",
    PORTAL_MYSQL_PASSWORD: "production-app-password",
    PORTAL_MYSQL_CA: "production-ca",
    PORTAL_STAGING_MYSQL_USER: "staging-user",
  };
  stripNonRuntimeDatabaseEnvironment(env);
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.PGHOST, undefined);
  assert.equal(env.PGPASSWORD, undefined);
  assert.equal(env.PORTAL_MYSQL_USER, "production-app-user");
  assert.equal(env.PORTAL_MYSQL_PASSWORD, "production-app-password");
  assert.equal(env.PORTAL_MYSQL_CA, "production-ca");
  assert.equal(env.PORTAL_STAGING_MYSQL_USER, undefined);
});

test("isolated PostgreSQL recovery keeps only its explicit proxy URL and selector", () => {
  const env: Record<string, string | undefined> = {
    NODE_ENV: "production",
    PORTAL_DB_BACKEND: "postgres",
    PORTAL_PG_CONNECTION_MODE: "cloud-sql-auth-proxy",
    PORTAL_RUNTIME_RECOVERY_PG_URL: "postgresql://one_portal_recovery_app@127.0.0.1:5433/one_training_portal_rollback",
    PORTAL_RETURN_CLOUD_SQL_CREDENTIALS_JSON: "proxy-credentials",
    PORTAL_RETURN_PG_URL: "operator-return-url",
    PORTAL_TRANSFER_PG_URL: "operator-transfer-url",
    PORTAL_STAGING_MYSQL_PASSWORD: "staging-password",
    PORTAL_MYSQL_PASSWORD: "mysql-app-password",
    DATABASE_URL: "postgresql://managed-primary",
    PGHOST: "inherited-host",
    SESSION_SECRET: "session-secret",
  };

  stripNonRuntimeDatabaseEnvironment(env);

  assert.equal(env.PORTAL_DB_BACKEND, "postgres");
  assert.equal(env.PORTAL_PG_CONNECTION_MODE, "cloud-sql-auth-proxy");
  assert.equal(env.PORTAL_RUNTIME_RECOVERY_PG_URL, "postgresql://one_portal_recovery_app@127.0.0.1:5433/one_training_portal_rollback");
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.PORTAL_RETURN_CLOUD_SQL_CREDENTIALS_JSON, undefined);
  assert.equal(env.PORTAL_RETURN_PG_URL, undefined);
  assert.equal(env.PORTAL_TRANSFER_PG_URL, undefined);
  assert.equal(env.PORTAL_STAGING_MYSQL_PASSWORD, undefined);
  assert.equal(env.PORTAL_MYSQL_PASSWORD, undefined);
  assert.equal(env.PGHOST, undefined);
  assert.equal(env.SESSION_SECRET, "session-secret");
});
