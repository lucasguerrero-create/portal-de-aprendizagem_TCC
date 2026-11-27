import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { and, eq, gt } from "drizzle-orm";
import { db, people, sessions, type Person } from "@workspace/db";
import { PortalError } from "./portal-domain";

declare global { namespace Express { interface Request { person?: Person } } }
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const cookieOptions = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/api/portal" };
export async function loadIdentity(req: Request, res: Response, next: NextFunction) {
  res.setHeader("Cache-Control", "no-store");
  // JSON-only mutations + rejecting cross-site requests prevent cookie-based CSRF.
  if (!["GET", "HEAD"].includes(req.method) && (req.get("sec-fetch-site") === "cross-site" || (req.method === "POST" && !req.is("application/json")))) {
    throw new PortalError(403, "Origem da solicitação não permitida.");
  }
  const token = req.cookies?.one_session;
  if (typeof token === "string") {
    const identityFilters = [
      eq(sessions.tokenHash, digest(token)),
      gt(sessions.expiresAt, new Date()),
      eq(people.active, true),
    ];
    const [row] = await db.select({ person: people }).from(sessions)
      .innerJoin(people, eq(people.id, sessions.personId))
      .where(and(...identityFilters));
    if (row) req.person = row.person;
  }
  next();
}
export function requirePerson(req: Request) {
  if (!req.person) throw new PortalError(401, "Entre para continuar.");
  return req.person;
}
export function requireAdmin(req: Request) {
  const p = requirePerson(req);
  if (p.role !== "admin") throw new PortalError(403, "Acesso exclusivo de administradores.");
  return p;
}
export async function revokeSession(req: Request, res: Response) {
  const token = req.cookies?.one_session;
  if (typeof token === "string") await db.delete(sessions).where(eq(sessions.tokenHash, digest(token)));
  res.clearCookie("one_session", cookieOptions);
}
export async function startSession(req: Request, res: Response, person: Person) {
  await revokeSession(req, res);
  const token = randomBytes(32).toString("hex");
  await db.insert(sessions).values({ tokenHash: digest(token), personId: person.id, expiresAt: new Date(Date.now() + 8 * 3600_000) });
  res.cookie("one_session", token, { ...cookieOptions, maxAge: 8 * 3600_000 });
}
