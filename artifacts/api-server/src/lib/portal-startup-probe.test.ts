import assert from "node:assert/strict";
import test from "node:test";
import { probePublishedRuntime, type StartupProbeConnection } from "./portal-startup-probe";

const env = {
  NODE_ENV: "production",
  PORTAL_MAINTENANCE_MODE: "true",
  PORTAL_MYSQL_DATABASE: "portal_app",
  PORTAL_MYSQL_HOST: "203.0.113.10",
  PORTAL_MYSQL_TLS_SERVER_NAME: "db.example.invalid",
  PORTAL_MYSQL_PASSWORD: "segredo-nao-pode-aparecer",
};

function fakeConnection(database = "portal_app", fail = false) {
  const statements: string[] = [];
  let released = 0;
  const connection: StartupProbeConnection = {
    async query(sql: string) {
      statements.push(sql);
      if (fail && sql.startsWith("SELECT"))
        throw Object.assign(new Error(`falha em ${env.PORTAL_MYSQL_HOST} ${env.PORTAL_MYSQL_PASSWORD}`), { code: "ER_ACCESS_DENIED_ERROR" });
      if (sql.startsWith("SELECT")) return [[{ database_name: database, current_account: "portal_app_user@%" }], []];
      if (sql.startsWith("SHOW")) return [[{ Variable_name: "Ssl_cipher", Value: "TLS_AES_256_GCM_SHA384" },
        { Variable_name: "Ssl_version", Value: "TLSv1.3" }], []];
      return [[], []];
    },
    release() { released++; },
  };
  return { connection, statements, released: () => released };
}

test("startup probe is read-only, rolls back and never prints host or secrets", async () => {
  const fake = fakeConnection();
  const result = await probePublishedRuntime(env, "mysql", async () => fake.connection);
  assert.deepEqual(fake.statements[0], "START TRANSACTION READ ONLY");
  assert.equal(fake.statements.at(-1), "ROLLBACK");
  assert.ok(fake.statements.every(sql => /^(START TRANSACTION READ ONLY|SELECT DATABASE|SHOW SESSION STATUS|ROLLBACK)/.test(sql)));
  assert.equal(fake.released(), 1);
  // Without a real TLS socket the certificate cannot be attested, so the probe must fail closed.
  assert.equal(result.status, "failed");
  const detail = result as { database?: string; currentAccount?: string };
  assert.equal(detail.database, "portal_app");
  assert.equal(detail.currentAccount, "portal_app_user@%");
  assert.equal(result.maintenanceMode, true);
  const text = JSON.stringify(result);
  for (const secret of [env.PORTAL_MYSQL_HOST, env.PORTAL_MYSQL_PASSWORD, env.PORTAL_MYSQL_TLS_SERVER_NAME])
    assert.ok(!text.includes(secret));
});

test("startup probe reports only a safe code on failure", async () => {
  const fake = fakeConnection("portal_app", true);
  const result = await probePublishedRuntime(env, "mysql", async () => fake.connection);
  assert.equal(result.status, "failed");
  assert.equal((result as { code?: string }).code, "ER_ACCESS_DENIED_ERROR");
  assert.equal(fake.statements.at(-1), "ROLLBACK");
  assert.ok(!JSON.stringify(result).includes(env.PORTAL_MYSQL_PASSWORD));
});

test("startup probe skips non-MySQL backends without opening a connection", async () => {
  const result = await probePublishedRuntime(env, "postgres", undefined);
  assert.equal(result.status, "skipped");
  assert.equal(result.backend, "postgres");
});
