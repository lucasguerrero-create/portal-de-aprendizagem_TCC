import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { once } from "node:events";
import type { RuntimeProbe } from "@workspace/api-zod";
import { createHealthRouter } from "./health";

async function withRouter(
  backend: string,
  runPrimary: () => Promise<RuntimeProbe>,
  callback: (url: string) => Promise<void>,
) {
  const app = express();
  app.use(createHealthRouter(() => backend, runPrimary));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/healthz/mysql`;
  try {
    await callback(url);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test("MySQL health check does not open a secondary connection in PostgreSQL mode", async () => {
  let probes = 0;
  await withRouter("postgres", async () => {
    probes++;
    return { status: "connected", backend: "mysql", readOnly: true, durationMs: 1 };
  }, async url => {
    const response = await fetch(url);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { status: "not_applicable" });
  });
  assert.equal(probes, 0);
});

test("MySQL health check probes only the selected primary pool", async () => {
  let probes = 0;
  await withRouter("mysql", async () => {
    probes++;
    return {
      status: "connected", backend: "mysql", readOnly: true,
      tlsVerified: true, identityVerified: true, durationMs: 1,
    };
  }, async url => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    const result = await response.json() as Record<string, unknown>;
    assert.equal(result.backend, "mysql");
    assert.equal(result.identityVerified, true);
  });
  assert.equal(probes, 1);
});
