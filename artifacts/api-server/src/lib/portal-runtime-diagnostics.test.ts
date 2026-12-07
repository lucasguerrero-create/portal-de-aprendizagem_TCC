import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import express from "express";
import { once } from "node:events";
import type { Connection } from "mysql2/promise";
import { automaticBootstrapAllowed } from "./portal-startup";
import { diagnosticConfiguration, probeMysqlPrimary, probeStaging, probeStorage, runtimeDiagnostics } from "./portal-runtime-diagnostics";
import { diagnosticsRouter } from "../routes/portal-diagnostics";
import { PortalError } from "./portal-domain";
import { GetPortalRuntimeDiagnosticsResponse } from "@workspace/api-zod";

const source = readFileSync("src/lib/mysql.test.ts", "utf8");
const body = source.match(/const testCertificatePem = \[([\s\S]*?)\]\.join/)![1];
const ca = [...body.matchAll(/"([^"]+)"/g)].map(match => match[1]).join("\n");
const env = {
  NODE_ENV: "development",
  PORTAL_STAGING_MYSQL_HOST: "192.0.2.1", PORTAL_STAGING_MYSQL_PORT: "3306",
  PORTAL_STAGING_MYSQL_DATABASE: "one_training_portal_staging",
  PORTAL_STAGING_MYSQL_TLS_SERVER_NAME: "instance.synthetic.invalid",
  PORTAL_STAGING_MYSQL_USER: "synthetic-user", PORTAL_STAGING_MYSQL_PASSWORD: "synthetic-password",
  PORTAL_STAGING_MYSQL_CA: ca,
  PORTAL_STAGING_MYSQL_CONNECTION_MODE: "direct",
};
test("production startup cannot bootstrap even when the old enable flag is true", () => {
  assert.equal(automaticBootstrapAllowed({ NODE_ENV: "production", PORTAL_INITIAL_ADMIN_BOOTSTRAP: "true" }), false);
  assert.equal(automaticBootstrapAllowed({}), false);
  assert.equal(automaticBootstrapAllowed({ NODE_ENV: "development" }), true);
  assert.equal(automaticBootstrapAllowed({ NODE_ENV: "development", PORTAL_MAINTENANCE_MODE: "true" }), false);
});
test("configuration reports presence only, with no connection values", () => {
  const config = diagnosticConfiguration(env);
  assert.equal(config.PORTAL_STAGING_MYSQL_PASSWORD, true);
  assert.equal(config.STAGING_CA, true);
  assert.equal(config.STAGING_CONNECTOR_ENABLED, false);
  assert.equal(config.DATABASE_URL, false);
  assert.equal(config.POSTGRES_RECOVERY_SELECTED, false);
  assert.equal(config.POSTGRES_RECOVERY_URL_CONFIGURED, false);
  assert.ok(Object.values(config).every(value => typeof value === "boolean"));
  for (const value of [env.PORTAL_STAGING_MYSQL_HOST, env.PORTAL_STAGING_MYSQL_PASSWORD, ca])
    assert.ok(!JSON.stringify(config).includes(value));
});
test("production diagnostics hide staging configuration even if stale variables remain", () => {
  const config = diagnosticConfiguration({
    NODE_ENV: "production",
    PORTAL_STAGING_MYSQL_HOST: "staging-host.invalid",
    PORTAL_STAGING_MYSQL_DATABASE: "one_training_portal_staging",
    PORTAL_STAGING_MYSQL_USER: "staging-user",
    PORTAL_STAGING_MYSQL_PASSWORD: "staging-password",
    GCP_MYSQL_SSL_CA: "staging-ca",
    PORTAL_STAGING_MYSQL_CA_SECRET: "GCP_MYSQL_SSL_CA",
  });
  assert.equal(config.PORTAL_STAGING_MYSQL_HOST, false);
  assert.equal(config.PORTAL_STAGING_MYSQL_DATABASE, false);
  assert.equal(config.PORTAL_STAGING_MYSQL_USER, false);
  assert.equal(config.PORTAL_STAGING_MYSQL_PASSWORD, false);
  assert.equal(config.STAGING_CA, false);
  assert.ok(!JSON.stringify(config).includes("staging-password"));
});
test("configuration reports recovery mode and URL presence without exposing values", () => {
  const recoveryUrl = "postgresql://synthetic-user:synthetic-password@127.0.0.1:5433/one_training_portal_rollback";
  const config = diagnosticConfiguration({
    PORTAL_PG_CONNECTION_MODE: "cloud-sql-auth-proxy",
    PORTAL_RUNTIME_RECOVERY_PG_URL: recoveryUrl,
  });
  assert.equal(config.POSTGRES_RECOVERY_SELECTED, true);
  assert.equal(config.POSTGRES_RECOVERY_URL_CONFIGURED, true);
  assert.ok(!JSON.stringify(config).includes(recoveryUrl));
  assert.ok(!JSON.stringify(config).includes("synthetic-password"));
});
test("MySQL primary diagnostic accepts only the environment's intended database and verified TLS", async () => {
  const queries: string[] = [];
  const result = await probeMysqlPrimary({ NODE_ENV: "development" }, async statement => {
    queries.push(statement);
    return statement.startsWith("SELECT")
      ? [{ connected: 1, name: "one_training_portal_staging" }]
      : [{ Value: "verified-cipher" }];
  });
  assert.equal(result.status, "connected");
  assert.equal(result.backend, "mysql");
  assert.equal(result.readOnly, true);
  assert.equal(result.tlsVerified, true);
  assert.equal(result.identityVerified, true);
  assert.deepEqual(queries, [
    "SELECT 1 AS connected, DATABASE() AS name",
    "SHOW SESSION STATUS LIKE 'Ssl_cipher'",
  ]);
  const production = await probeMysqlPrimary({ NODE_ENV: "production" }, async statement =>
    statement.startsWith("SELECT") ? [{ connected: 1, name: "one_training_portal_staging" }] : [{ Value: "cipher" }]);
  assert.equal(production.status, "failed");
  const wrongEnvironment = await probeMysqlPrimary({ NODE_ENV: "test" }, async () => {
    throw new Error("Must not query an unapproved environment.");
  });
  assert.equal(wrongEnvironment.status, "failed");
});
test("staging uses strict TLS and only a read-only transaction with SELECT 1", async () => {
  const queries: string[] = [];
  let destroyed = false;
  const result = await probeStaging(env, async options => {
    const ssl = options.ssl as { rejectUnauthorized: boolean; verifyIdentity: boolean };
    assert.equal(ssl.rejectUnauthorized, true); assert.equal(ssl.verifyIdentity, true);
    assert.equal(options.database, "one_training_portal_staging");
    return {
      query: async ({ sql }: { sql: string }) => {
        queries.push(sql);
        if (sql.startsWith("SELECT")) return [[{ connected: 1, name: "one_training_portal_staging" }], []];
        if (sql.startsWith("SHOW")) return [[{ Value: "verified-cipher" }], []];
        return [[], []];
      },
      destroy: () => { destroyed = true; },
    } as unknown as Pick<Connection, "query" | "destroy">;
  });
  assert.equal(result.status, "connected"); assert.equal(result.identityVerified, true);
  assert.deepEqual(queries, ["START TRANSACTION READ ONLY", "SELECT 1 AS connected, DATABASE() AS name", "SHOW SESSION STATUS LIKE 'Ssl_cipher'", "ROLLBACK"]);
  assert.equal(destroyed, true);
});
test("staging probe refuses production before opening any connection", async () => {
  let connectionOpened = false;
  const result = await probeStaging({ ...env, NODE_ENV: "production" }, async () => {
    connectionOpened = true;
    throw new Error("production must not probe staging");
  });
  assert.equal(result.status, "not_configured");
  assert.equal(connectionOpened, false);
});
test("runtime diagnostics never invokes the staging probe in production", async () => {
  let stagingProbes = 0;
  const result = await runtimeDiagnostics({ NODE_ENV: "production" }, {
    primary: async () => ({ status: "connected", backend: "postgres", readOnly: true, durationMs: 1 }),
    staging: async () => {
      stagingProbes++;
      throw new Error("staging probe is forbidden in production");
    },
    storage: async () => ({ status: "not_configured", readOnly: true, durationMs: 1 }),
  });
  assert.equal(result.data.primary.backend, "postgres");
  assert.equal(result.data.staging.status, "not_configured");
  assert.equal(stagingProbes, 0);
});
test("runtime diagnostics probes only the staging database in development", async () => {
  let stagingProbes = 0;
  const result = await runtimeDiagnostics(env, {
    primary: async () => ({ status: "connected", backend: "mysql", readOnly: true, durationMs: 1 }),
    staging: async env => {
      stagingProbes++;
      assert.equal(env.PORTAL_STAGING_MYSQL_DATABASE, "one_training_portal_staging");
      return { status: "connected", backend: "mysql", readOnly: true, durationMs: 1 };
    },
    storage: async () => ({ status: "not_configured", readOnly: true, durationMs: 1 }),
  });
  assert.equal(result.data.primary.backend, "mysql");
  assert.equal(result.data.staging.status, "connected");
  assert.equal(stagingProbes, 1);
});
test("optional Cloud SQL Connector staging probe is read-only and closes its connector", async () => {
  const queries: string[] = [];
  let directConnectCalled = false;
  let connectorClosed = false;
  const result = await probeStaging(
    {
      ...env,
      PORTAL_STAGING_MYSQL_CONNECTION_MODE: "cloud-sql-connector",
      PORTAL_STAGING_MYSQL_INSTANCE_CONNECTION_NAME: "project-id:us-east1:mysql-onec-dev",
      PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON: "{\"type\":\"service_account\",\"private_key\":\"not-logged\"}",
    },
    async () => {
      directConnectCalled = true;
      throw new Error("Direct route must not be used for connector mode.");
    },
    async () => ({
      connection: {
        query: async ({ sql }: { sql: string }) => {
          queries.push(sql);
          if (sql.startsWith("SELECT")) return [[{ connected: 1, name: "one_training_portal_staging" }], []];
          if (sql.startsWith("SHOW")) return [[{ Value: "TLS_AES_256_GCM_SHA384" }], []];
          return [[], []];
        },
        destroy: () => {},
      } as unknown as Pick<Connection, "query" | "destroy">,
      closeConnector: () => { connectorClosed = true; },
    }),
  );

  assert.equal(result.status, "connected");
  assert.equal(result.tlsVerified, true);
  assert.equal(result.identityVerified, true);
  assert.equal(result.readOnly, true);
  assert.equal(directConnectCalled, false);
  assert.equal(connectorClosed, true);
  assert.deepEqual(queries, [
    "START TRANSACTION READ ONLY",
    "SELECT 1 AS connected, DATABASE() AS name",
    "SHOW SESSION STATUS LIKE 'Ssl_cipher'",
    "SELECT name FROM one_portal_locks LIMIT 0",
    "SELECT id FROM one_departments LIMIT 0",
    "ROLLBACK",
  ]);
});
test("connector mode never falls back to direct MySQL when its credentials are missing", async () => {
  let directConnectCalled = false;
  const result = await probeStaging({
    ...env,
    PORTAL_STAGING_MYSQL_CONNECTION_MODE: "cloud-sql-connector",
    PORTAL_STAGING_MYSQL_INSTANCE_CONNECTION_NAME: "project-id:us-east1:mysql-onec-dev",
  }, async () => {
    directConnectCalled = true;
    throw new Error("Direct route must not be used for connector mode.");
  });
  assert.equal(result.status, "failed");
  assert.equal(directConnectCalled, false);
  assert.ok(!JSON.stringify(result).includes("PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON"));
});
test("connector errors never reveal the supplied credential JSON", async () => {
  const secretJson = "{\"type\":\"service_account\",\"private_key\":\"synthetic-private-key\"}";
  const result = await probeStaging({
    ...env,
    PORTAL_STAGING_MYSQL_CONNECTION_MODE: "cloud-sql-connector",
    PORTAL_STAGING_MYSQL_INSTANCE_CONNECTION_NAME: "project-id:us-east1:mysql-onec-dev",
    PORTAL_STAGING_CLOUD_SQL_CREDENTIALS_JSON: secretJson,
  }, async () => {
    throw new Error("Direct route must not be used for connector mode.");
  }, async () => {
    throw new Error(secretJson);
  });
  assert.equal(result.status, "failed");
  assert.ok(!JSON.stringify(result).includes(secretJson));
  assert.ok(!JSON.stringify(result).includes("synthetic-private-key"));
});
test("connection failures are sanitized and never change the primary connection", async () => {
  const result = await probeStaging(env, async () => {
    throw Object.assign(new Error(`${env.PORTAL_STAGING_MYSQL_PASSWORD} ${env.PORTAL_STAGING_MYSQL_HOST}`), { code: "ECONNREFUSED" });
  });
  assert.equal(result.status, "failed"); assert.equal(result.code, "ECONNREFUSED");
  assert.ok(!result.message!.includes(env.PORTAL_STAGING_MYSQL_PASSWORD));
  assert.ok(!result.message!.includes(env.PORTAL_STAGING_MYSQL_HOST));
  let opened = false;
  const invalid = await probeStaging({ ...env, PORTAL_STAGING_MYSQL_DATABASE: "lms_ensinamentos" }, async () => {
    opened = true; throw new Error("must not connect");
  });
  assert.equal(invalid.status, "failed"); assert.equal(opened, false);
});
test("missing App Storage configuration never lists or changes files", async () => {
  assert.equal((await probeStorage({})).status, "not_configured");
});
test("HTTP diagnostics require a non-temporary admin before running any probe", async () => {
  let probes = 0;
  const app = express();
  app.use((req, _res, next) => {
    const role = req.get("x-synthetic-role");
    if (role) req.person = { id: "synthetic", name: "Synthetic", email: "synthetic.invalid",
      passwordHash: "synthetic", departmentId: null, role: role === "temporary" ? "admin" : role,
      active: true, mustChangePassword: role === "temporary", isDemo: false };
    next();
  });
  const primary = { status: "connected" as const, readOnly: true, durationMs: 1, backend: "mysql" };
  app.use("/portal/diagnostics", diagnosticsRouter(async () => {
    probes++;
    await new Promise(resolve => setTimeout(resolve, 10));
    return { data: { diagnosticVersion: "test", checkedAt: new Date().toISOString(),
      environment: "development" as const, configuration: { STAGING_CA: true, MYSQL_PRIMARY_SELECTED: true },
      primary, staging: { status: "failed" as const, readOnly: true, durationMs: 1, code: "ECONNREFUSED" }, storage: primary } };
  }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error instanceof PortalError ? error.status : 500).json({ error: "denied" });
  });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/portal/diagnostics/runtime`;
  try {
    for (const [role, status] of [["", 401], ["learner", 403], ["temporary", 403]] as const) {
      const response = await fetch(url, { headers: role ? { "x-synthetic-role": role } : {} });
      assert.equal(response.status, status);
    }
    assert.equal(probes, 0);
    const responses = await Promise.all(Array.from({ length: 4 }, () => fetch(url, { headers: { "x-synthetic-role": "admin" } })));
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const data = GetPortalRuntimeDiagnosticsResponse.parse(await response.json()).data;
      assert.equal(data.primary.backend, "mysql");
      assert.equal(data.primary.status, "connected");
      assert.equal(data.staging.status, "failed");
    }
    assert.equal(probes, 1, "concurrent admin probes must be coalesced");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
