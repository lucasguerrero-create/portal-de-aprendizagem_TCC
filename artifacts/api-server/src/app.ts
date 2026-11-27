import express, { type Express, type RequestHandler } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { portalMaintenanceMiddleware } from "./lib/portal-maintenance";

export function createApiApp(
  maintenanceMiddleware: RequestHandler = portalMaintenanceMiddleware,
): Express {
  const app: Express = express();
  // Keep the actual route behavior explicit: Express matches path casing without distinction.
  app.set("case sensitive routing", false);

  app.use(
    pinoHttp({
      logger,
      serializers: {
        req(req) {
          return {
            id: req.id,
            method: req.method,
            url: req.url?.split("?")[0],
          };
        },
        res(res) {
          return {
            statusCode: res.statusCode,
          };
        },
      },
    }),
  );
  app.use(maintenanceMiddleware);
  app.use(cors({ origin: false }));
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true }));

  app.use("/api", router);
  return app;
}

export default createApiApp();
