import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";
import type { Server } from "node:http";
import { test } from "node:test";
import {
  createPortalMaintenanceGate,
  parsePortalMaintenanceMode,
  registerAfterPortalResponse,
} from "./portal-maintenance";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function startTestServer(gate: ReturnType<typeof createPortalMaintenanceGate>) {
  const app = express();
  let writes = 0;
  let activityWrites = 0;
  app.use(gate.middleware);
  app.get("/api/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/healthz/maintenance", (_req, res) => res.json(gate.status()));
  app.get("/api/portal/diagnostics/runtime", (_req, res) => res.json({ readOnly: true }));
  app.post("/api/portal/session", (_req, res) => {
    writes += 1;
    res.sendStatus(201);
  });
  app.get("/api/portal/material", (_req, res) => {
    registerAfterPortalResponse(res, async () => { activityWrites += 1; });
    res.sendStatus(200);
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
    writes: () => writes,
    activityWrites: () => activityWrites,
  };
}

async function closeTestServer(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

test("maintenance mode parses only explicit on/off values", () => {
  assert.equal(parsePortalMaintenanceMode(undefined), false);
  assert.equal(parsePortalMaintenanceMode(""), false);
  assert.equal(parsePortalMaintenanceMode("true"), true);
  assert.equal(parsePortalMaintenanceMode("ON"), true);
  assert.equal(parsePortalMaintenanceMode("0"), false);
  assert.equal(parsePortalMaintenanceMode("off"), false);
  assert.throws(() => parsePortalMaintenanceMode("sometimes"), /PORTAL_MAINTENANCE_MODE/);
});

test("maintenance blocks portal requests before handlers but leaves safe probes available", async () => {
  const gate = createPortalMaintenanceGate(true);
  const { server, url, writes, activityWrites } = await startTestServer(gate);
  try {
    const blocked = await fetch(`${url}/api/portal/session`, { method: "POST" });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.headers.get("retry-after"), "30");
    assert.deepEqual(await blocked.json(), {
      error: "O portal está temporariamente em manutenção.",
      code: "PORTAL_MAINTENANCE",
    });
    assert.equal(writes(), 0);
    const blockedPortalPaths = [
      ["POST", "/API/portal/session"],
      ["POST", "/Api/portal/actions"],
      ["DELETE", "/api/portal/session"],
      ["POST", "/api/portal/password-reset/request"],
      ["POST", "/api/portal/password-reset/verify"],
      ["POST", "/api/portal/password-reset/complete"],
      ["POST", "/api/portal/invitations/retry"],
      ["POST", "/api/portal/actions"],
      ["GET", "/api/portal/state"],
      ["GET", "/api/portal/enrollments/e/lessons/l/materials/0/view"],
      ["GET", "/api/portal/material"],
    ] as const;
    for (const [method, path] of blockedPortalPaths)
      assert.equal((await fetch(`${url}${path}`, { method })).status, 503, `${method} ${path}`);
    assert.equal(activityWrites(), 0);

    assert.equal((await fetch(`${url}/api/healthz`)).status, 200);
    assert.deepEqual(await (await fetch(`${url}/api/portal/diagnostics/runtime`)).json(), { readOnly: true });
    assert.deepEqual(await (await fetch(`${url}/api/healthz/maintenance`)).json(), {
      scope: "instance",
      maintenanceMode: true,
      inFlight: 0,
      drained: true,
    });
  } finally {
    await closeTestServer(server);
  }
});

test("activation blocks new writes and drain waits for accepted requests", async () => {
  const gate = createPortalMaintenanceGate();
  const { server, url, writes } = await startTestServer(gate);
  const requestStarted = deferred();
  const releaseRequest = deferred();
  const app = express();
  app.use(gate.middleware);
  app.get("/api/portal/slow", async (_req, res) => {
    requestStarted.resolve();
    await releaseRequest.promise;
    res.sendStatus(200);
  });
  const slowServer = app.listen(0, "127.0.0.1");
  await once(slowServer, "listening");
  const slowAddress = slowServer.address();
  assert.ok(slowAddress && typeof slowAddress !== "string");
  try {
    const inFlightResponse = fetch(`http://127.0.0.1:${slowAddress.port}/api/portal/slow`);
    await requestStarted.promise;
    gate.setEnabledForTest(true);

    const blocked = await fetch(`${url}/api/portal/session`, { method: "POST" });
    assert.equal(blocked.status, 503);
    assert.equal(writes(), 0);
    assert.deepEqual(gate.status(), {
      scope: "instance",
      maintenanceMode: true,
      inFlight: 1,
      drained: false,
    });

    const drain = gate.waitForDrain(2000);
    releaseRequest.resolve();
    assert.equal((await inFlightResponse).status, 200);
    assert.equal(await drain, true);
    assert.equal(gate.status().drained, true);

    gate.setEnabledForTest(false);
    assert.equal((await fetch(`${url}/api/portal/session`, { method: "POST" })).status, 201);
    assert.equal(writes(), 1);
  } finally {
    releaseRequest.resolve();
    await closeTestServer(slowServer);
    await closeTestServer(server);
  }
});

test("drain includes successful-response activity writes", async () => {
  const gate = createPortalMaintenanceGate();
  const taskStarted = deferred();
  const releaseTask = deferred();
  const app = express();
  app.use(gate.middleware);
  app.get("/api/portal/material", (_req, res) => {
    registerAfterPortalResponse(res, async () => {
      taskStarted.resolve();
      await releaseTask.promise;
    });
    res.sendStatus(200);
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/portal/material`);
    assert.equal(response.status, 200);
    await taskStarted.promise;
    gate.setEnabledForTest(true);
    assert.equal(gate.status().inFlight, 1);
    assert.equal(gate.status().drained, false);

    const drain = gate.waitForDrain(2000);
    releaseTask.resolve();
    assert.equal(await drain, true);
    assert.equal(gate.status().inFlight, 0);
    assert.equal(gate.status().drained, true);
  } finally {
    releaseTask.resolve();
    await closeTestServer(server);
  }
});

test("an aborted API response fails closed instead of falsely reporting a drained request", async () => {
  const gate = createPortalMaintenanceGate();
  const requestStarted = deferred();
  const responseClosed = deferred();
  const releaseRequest = deferred();
  const app = express();
  app.use(gate.middleware);
  app.get("/api/portal/slow", async (_req, res) => {
    requestStarted.resolve();
    res.once("close", () => responseClosed.resolve());
    await releaseRequest.promise;
    res.sendStatus(200);
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const controller = new AbortController();
  try {
    const request = fetch(`http://127.0.0.1:${address.port}/api/portal/slow`, {
      signal: controller.signal,
    }).catch(() => undefined);
    await requestStarted.promise;
    gate.setEnabledForTest(true);
    controller.abort();
    await responseClosed.promise;

    assert.equal(gate.status().inFlight, 1);
    assert.equal(gate.status().drained, false);
    assert.equal(await gate.waitForDrain(20), false);
    releaseRequest.resolve();
    await request;
  } finally {
    releaseRequest.resolve();
    await closeTestServer(server);
  }
});
