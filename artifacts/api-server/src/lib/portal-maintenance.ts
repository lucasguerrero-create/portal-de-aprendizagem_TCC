import type { Request, RequestHandler, Response } from "express";

const maintenanceSafePaths = new Set([
  "/api/healthz",
  "/api/healthz/maintenance",
  "/api/portal/diagnostics/runtime",
]);

type AfterResponseTask = () => Promise<void>;
type DrainRequestResponse = Response & {
  locals: Response["locals"] & {
    portalAfterResponseTasks?: AfterResponseTask[];
  };
};

export function parsePortalMaintenanceMode(value: string | undefined): boolean {
  if (value === undefined || value.trim() === "") return false;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "on"].includes(normalized)) return true;
  if (["0", "false", "off"].includes(normalized)) return false;
  throw new Error("PORTAL_MAINTENANCE_MODE deve ser true/false, on/off ou 1/0.");
}

export function registerAfterPortalResponse(res: Response, task: AfterResponseTask): void {
  const tasks = (res as DrainRequestResponse).locals.portalAfterResponseTasks;
  if (!tasks) throw new Error("Registro de atividade após a resposta exige o middleware de drenagem.");
  tasks.push(task);
}

export function createPortalMaintenanceGate(initiallyEnabled = false) {
  let enabled = initiallyEnabled;
  let inFlight = 0;
  const drainWaiters = new Set<() => void>();

  const notifyDrainWaiters = () => {
    for (const waiter of drainWaiters) waiter();
  };

  const middleware: RequestHandler = (req, res, next) => {
    // Express route matching is case-insensitive by default. Normalize the
    // request path here too so casing cannot bypass the API-wide gate.
    const normalizedPath = req.path.toLowerCase();
    const isApiRequest = normalizedPath === "/api" || normalizedPath.startsWith("/api/");
    const isSafeRead = ["GET", "HEAD"].includes(req.method) && maintenanceSafePaths.has(normalizedPath);
    if (isSafeRead) return next();

    if (enabled && isApiRequest) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Retry-After", "30");
      res.status(503).json({
        error: "O portal está temporariamente em manutenção.",
        code: "PORTAL_MAINTENANCE",
      });
      return;
    }

    if (!isApiRequest) return next();

    inFlight += 1;
    const tasks: AfterResponseTask[] = [];
    (res as DrainRequestResponse).locals.portalAfterResponseTasks = tasks;
    let completed = false;

    const complete = () => {
      if (completed) return;
      completed = true;
      void (async () => {
        try {
          if (tasks.length) {
            await Promise.allSettled(tasks.map(task => Promise.resolve().then(task)));
          }
        } finally {
          inFlight -= 1;
          notifyDrainWaiters();
        }
      })();
    };

    res.once("finish", complete);
    res.once("close", () => {
      if (!res.writableFinished)
        req.log?.warn({ method: req.method }, "API response closed before completion; maintenance drain remains blocked");
    });
    next();
  };

  const status = () => ({
    scope: "instance" as const,
    maintenanceMode: enabled,
    inFlight,
    drained: enabled && inFlight === 0,
  });

  const waitForDrain = (timeoutMs: number) => {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      return Promise.reject(new Error("O tempo limite de drenagem deve ser positivo."));
    if (!enabled) return Promise.resolve(false);
    if (inFlight === 0) return Promise.resolve(true);
    return new Promise<boolean>(resolve => {
      let settled = false;
      const finish = (drained: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        drainWaiters.delete(check);
        resolve(drained);
      };
      const check = () => {
        if (!enabled) finish(false);
        else if (inFlight === 0) finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      drainWaiters.add(check);
      check();
    });
  };

  return {
    middleware,
    status,
    waitForDrain,
    // Used by isolated tests; production has no route or API that changes this state.
    setEnabledForTest: (next: boolean) => {
      enabled = next;
      notifyDrainWaiters();
    },
  };
}

const productionGate = createPortalMaintenanceGate(
  parsePortalMaintenanceMode(process.env.PORTAL_MAINTENANCE_MODE),
);

export const portalMaintenanceMiddleware = productionGate.middleware;
export const portalMaintenanceStatus = productionGate.status;
