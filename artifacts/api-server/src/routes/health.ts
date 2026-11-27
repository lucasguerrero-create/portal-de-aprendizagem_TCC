import { Router, type IRouter } from "express";
import { databaseBackend } from "@workspace/db";
import { HealthCheckResponse } from "@workspace/api-zod";
import { portalMaintenanceStatus } from "../lib/portal-maintenance";
import { probePrimary } from "../lib/portal-runtime-diagnostics";
import type { RuntimeProbe } from "@workspace/api-zod";

export function createHealthRouter(
  getBackend: () => string = () => databaseBackend,
  runPrimaryProbe: () => Promise<RuntimeProbe> = probePrimary,
): IRouter {
  const router: IRouter = Router();

  router.get("/healthz", (_req, res) => {
    const data = HealthCheckResponse.parse({ status: "ok" });
    res.json(data);
  });

  router.get("/healthz/maintenance", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(portalMaintenanceStatus());
  });

  router.get("/healthz/mysql", async (_req, res): Promise<void> => {
    if (getBackend() !== "mysql") {
      res.status(404).json({ status: "not_applicable" });
      return;
    }
    const result = await runPrimaryProbe();
    res.status(result.status === "connected" ? 200 : 503).json(result);
  });

  return router;
}

export default createHealthRouter();
