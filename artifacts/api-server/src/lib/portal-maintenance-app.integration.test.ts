import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { test } from "node:test";
import { createApiApp } from "../app";
import { createPortalMaintenanceGate } from "./portal-maintenance";

const apiPrefixes = ["/api", "/API", "/Api"] as const;

async function startServer(app: ReturnType<typeof createApiApp>) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function closeServer(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

test("full Express app gates case-insensitive API routes and preserves diagnostic auth", async () => {
  const gate = createPortalMaintenanceGate(false);
  const app = createApiApp(gate.middleware);
  assert.equal(app.get("case sensitive routing"), false);

  const { server, url } = await startServer(app);
  try {
    for (const prefix of apiPrefixes) {
      const health = await fetch(`${url}${prefix}/healthz`);
      assert.equal(health.status, 200, `${prefix}/healthz remains available when maintenance is off`);

      const unauthenticatedWrite = await fetch(`${url}${prefix}/portal/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unauthenticatedWrite.status, 401, `${prefix}/portal/actions reaches the actual auth guard`);
    }
    assert.deepEqual(gate.status(), {
      scope: "instance",
      maintenanceMode: false,
      inFlight: 0,
      drained: false,
    });

    gate.setEnabledForTest(true);
    for (const prefix of apiPrefixes) {
      const blockedWrite = await fetch(`${url}${prefix}/portal/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(blockedWrite.status, 503, `${prefix}/portal/actions must stop before its handler`);
      assert.equal(blockedWrite.headers.get("retry-after"), "30");

      const blockedLogin = await fetch(`${url}${prefix}/portal/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      });
      assert.equal(blockedLogin.status, 503, `${prefix}/portal/session must stop before body parsing and route handling`);

      const health = await fetch(`${url}${prefix}/healthz`);
      assert.equal(health.status, 200, `${prefix}/healthz remains allowlisted`);

      const diagnostic = await fetch(`${url}${prefix}/portal/diagnostics/runtime`);
      assert.equal(diagnostic.status, 401, `${prefix} diagnostic remains behind admin authentication`);
    }

    assert.deepEqual(gate.status(), {
      scope: "instance",
      maintenanceMode: true,
      inFlight: 0,
      drained: true,
    });

    gate.setEnabledForTest(false);
    for (const prefix of apiPrefixes) {
      const unauthenticatedWrite = await fetch(`${url}${prefix}/portal/actions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(unauthenticatedWrite.status, 401, `${prefix}/portal/actions is reachable again when maintenance is off`);
    }
  } finally {
    await closeServer(server);
  }
});
