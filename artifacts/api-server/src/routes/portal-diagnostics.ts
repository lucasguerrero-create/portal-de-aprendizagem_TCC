import { Router } from "express";
import { GetPortalRuntimeDiagnosticsResponse } from "@workspace/api-zod";
import { requireAdmin } from "../lib/portal-auth";
import { PortalError } from "../lib/portal-domain";
import { runtimeDiagnostics } from "../lib/portal-runtime-diagnostics";

export function diagnosticsRouter(run = runtimeDiagnostics) {
  const router = Router();
  // One bounded/coalesced probe per process, never before authorization.
  let cached: Awaited<ReturnType<typeof run>> | undefined;
  let until = 0;
  let pending: ReturnType<typeof run> | undefined;
  router.get("/runtime", async (req, res): Promise<void> => {
    const person = requireAdmin(req);
    if (person.mustChangePassword) throw new PortalError(403, "Altere sua senha temporária antes de continuar.");
    res.setHeader("Cache-Control", "no-store");
    if (!cached || Date.now() >= until) {
      pending ??= run();
      try { cached = await pending; until = Date.now() + 30000; }
      finally { pending = undefined; }
    }
    res.json(GetPortalRuntimeDiagnosticsResponse.parse(cached));
  });
  return router;
}
export default diagnosticsRouter();
