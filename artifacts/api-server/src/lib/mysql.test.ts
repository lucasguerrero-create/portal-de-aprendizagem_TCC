import assert from "node:assert/strict";
import test from "node:test";
import {
  checkMysqlConnection,
  normalizeMysqlCa,
  readMysqlConfiguration,
  type MysqlConfiguration,
} from "@workspace/db/mysql";
import { X509Certificate } from "node:crypto";

const testCertificatePem = [
  "-----BEGIN CERTIFICATE-----",
  "MIIDDTCCAfWgAwIBAgIUEk1HoFu+npvZZuZ/LSPpylpeXWAwDQYJKoZIhvcNAQEL",
  "BQAwFjEUMBIGA1UEAwwLT05FIHRlc3QgQ0EwHhcNMjYxMTExMTYzNjI3WhcNMzYx",
  "MTA4MTYzNjI3WjAWMRQwEgYDVQQDDAtPTkUgdGVzdCBDQTCCASIwDQYJKoZIhvcN",
  "AQEBBQADggEPADCCAQoCggEBAPdqLnRP5mOBPrCDQ4C4msdnkIKKdoN3sR0JNVrC",
  "Ksd/z4SEnTy4pOCJKpMRVtC8Xr8okzhJ9+KLD4H6ei/dv7gLddANF9DyruK9hyCk",
  "236fWKhVMKaAuW4d8lRy+CEISVBV0yElGLjtVNMFLb7q7W/rJNrMW9K/usLBvuQV",
  "Cxki6uT5/85Oa4Z10dylsvDLJCAVPkQVtLRX0cqVd3ea9esMBRQw+AgU9jCB+DN0",
  "y4IJYq94wQrNM9o7p27jUWdG66MoNyIjsN9CQa99h0QM7p3EmjvfXRyGoYFmTy8p",
  "TReGbl1hBkdLsxGJ87TqfAbV5u0QVBwiJFuy6IdC8dynmy8CAwEAAaNTMFEwHQYD",
  "VR0OBBYEFGJ8T1QlZ9NwnMnQMWEJ+ESfmaIeMB8GA1UdIwQYMBaAFGJ8T1QlZ9Nw",
  "nMnQMWEJ+ESfmaIeMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEB",
  "ACqnp4RV1cIaPC7T11tgUGL+5X7glLJk8VB1Pq4Nuh7l/a2ahQN/OuL1Y3IZRf57",
  "/iJGnLsF2JSNL7665JY00KW7TAnHQY3lbb9Lg/tJh+AWbszHO+hraYNBaL2WiJZy",
  "4sDYGnf9nQaoWCLY+OsgxA922qEcDJs08cWQKW1//rL2oXyvo4r0WxxU33uIGPOD",
  "19w8zNVVd3i03lfs0GK4LtMXbX2hIGmnJ3BNw0dKuucuiitVIZZpP8cKCmoFIxBv",
  "usMWKxR/34k03MG3odh/N26+5aZmmTncNli5fyzEK7GXqoSkMCx2nmsjcSfsCb61",
  "OoKZqfpnf4Jxk885vbaRUB0=",
  "-----END CERTIFICATE-----",
].join("\n");
const testCertificateFingerprint = new X509Certificate(
  testCertificatePem,
).fingerprint256;

const validEnvironment = {
  MYSQL_HOST: "mysql.example.internal",
  MYSQL_PORT: "3306",
  MYSQL_DATABASE: "lms_ensinamentos",
  MYSQL_USER: "portal-reader",
  MYSQL_PASSWORD: "test-password",
  GCP_MYSQL_SSL_CA: testCertificatePem,
};

test("accepts a complete configuration for the required database", () => {
  const result = readMysqlConfiguration(validEnvironment);

  assert.equal(result.status, "configured");
  if (result.status !== "configured") return;

  assert.equal(result.options.host, validEnvironment.MYSQL_HOST);
  assert.equal(result.options.port, 3306);
  assert.equal(result.options.database, "lms_ensinamentos");
  assert.equal(result.options.user, validEnvironment.MYSQL_USER);
  assert.equal(result.options.password, validEnvironment.MYSQL_PASSWORD);
});

test("normalizes multiline PEM and keeps TLS certificate verification enabled", () => {
  const result = readMysqlConfiguration(validEnvironment);
  assert.equal(result.status, "configured");
  if (result.status !== "configured") return;
  assert.deepEqual(result.options.ssl, {
    ca: testCertificatePem,
    rejectUnauthorized: true,
  });
});

test("normalizes flattened PEM and preserves its certificate fingerprint", () => {
  const flattened = testCertificatePem.replace(/\r?\n/g, "");
  const normalized = normalizeMysqlCa(flattened);

  assert.equal(normalized, testCertificatePem);
  assert.equal(new X509Certificate(normalized).fingerprint256, testCertificateFingerprint);
});

test("normalizes escaped newline PEM", () => {
  const escaped = testCertificatePem.replace(/\n/g, "\\n");

  assert.equal(normalizeMysqlCa(escaped), testCertificatePem);
});

test("preserves and validates every certificate in a bundle", () => {
  const bundle = `${testCertificatePem}\n${testCertificatePem}`;
  const normalized = normalizeMysqlCa(bundle);
  const blocks =
    normalized.match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g,
    ) ?? [];

  assert.equal(blocks.length, 2);
  assert.deepEqual(
    blocks.map((block) => new X509Certificate(block).fingerprint256),
    [testCertificateFingerprint, testCertificateFingerprint],
  );
});

test("rejects invalid Base64 without stripping invalid characters", () => {
  const invalidPem = testCertificatePem.replace("MIID", "MI!D");

  assert.throws(
    () => normalizeMysqlCa(invalidPem),
    {
      name: "InvalidMysqlCaError",
      message: "GCP_MYSQL_SSL_CA must contain valid PEM certificate blocks.",
    },
  );
  assert.equal(
    readMysqlConfiguration({
      ...validEnvironment,
      GCP_MYSQL_SSL_CA: invalidPem,
    }).status,
    "invalid_configuration",
  );
});

test("reports incomplete configuration without exposing supplied values", () => {
  const result = readMysqlConfiguration({
    MYSQL_HOST: "private-host",
    MYSQL_PASSWORD: "private-password",
  });

  assert.deepEqual(result, { status: "not_configured" });
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("rejects invalid ports and a different database without echoing values", () => {
  for (const MYSQL_PORT of ["3306;secret", "0", "65536"]) {
    const result = readMysqlConfiguration({ ...validEnvironment, MYSQL_PORT });
    assert.deepEqual(result, { status: "invalid_configuration" });
    assert.equal(JSON.stringify(result).includes(MYSQL_PORT), false);
  }

  const wrongDatabase = readMysqlConfiguration({
    ...validEnvironment,
    MYSQL_DATABASE: "other_database",
  });
  assert.deepEqual(wrongDatabase, { status: "invalid_configuration" });
});

test("rejects a missing CA instead of creating an unverified connection", () => {
  const { GCP_MYSQL_SSL_CA: _ca, ...environmentWithoutCa } = validEnvironment;
  assert.deepEqual(readMysqlConfiguration(environmentWithoutCa), {
    status: "invalid_configuration",
  });
});

test("verifies connectivity using only a read-only SELECT", async () => {
  const configuration = readMysqlConfiguration(validEnvironment);
  assert.equal(configuration.status, "configured");

  let queryText = "";
  const result = await checkMysqlConnection(
    {
      async query(sql: string) {
        queryText = sql;
        return [[{ connected: 1 }], []];
      },
    } as never,
    configuration,
  );

  assert.deepEqual(result, { status: "connected" });
  assert.equal(queryText, "SELECT 1 AS connected");
});

test("sanitizes connection failures instead of returning driver errors", async () => {
  const configuration = readMysqlConfiguration(validEnvironment);
  assert.equal(configuration.status, "configured");

  const result = await checkMysqlConnection(
    {
      async query() {
        throw new Error("private-user private-password mysql.example.internal");
      },
    } as never,
    configuration,
  );

  assert.deepEqual(result, { status: "connection_failed", reason: "unknown" });
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("reports a safe TLS category without exposing certificate errors", async () => {
  const configuration = readMysqlConfiguration(validEnvironment);
  assert.equal(configuration.status, "configured");
  const result = await checkMysqlConnection(
    {
      async query() {
        throw Object.assign(
          new Error("sensitive certificate and connection details"),
          { code: "HANDSHAKE_SSL_ERROR" },
        );
      },
    } as never,
    configuration,
  );

  assert.deepEqual(result, { status: "connection_failed", reason: "tls" });
  assert.equal(JSON.stringify(result).includes("sensitive"), false);
});

test("distinguishes missing configuration from an unreachable server", async () => {
  const missing: MysqlConfiguration = { status: "not_configured" };
  const configured: MysqlConfiguration = { status: "configured", options: {} };

  assert.deepEqual(await checkMysqlConnection(null, missing), {
    status: "not_configured",
  });
  assert.deepEqual(await checkMysqlConnection(null, configured), {
    status: "connection_failed",
    reason: "unknown",
  });
});
