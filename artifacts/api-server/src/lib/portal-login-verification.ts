import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, loginVerifications, people, type Person } from "@workspace/db/mysql-runtime";
import { canAuthenticatePortalPerson, passwordMatches, PortalError } from "./portal-domain";
import { logger } from "./logger";

const RESEND_API_URL = "https://api.resend.com/emails";
const MAIL_REQUEST_TIMEOUT_MS = 10_000;
const CODE_TTL_MS = 10 * 60_000;
const CODE_COOLDOWN_MS = 60_000;
const REQUEST_WINDOW_MS = 15 * 60_000;
const REQUEST_LIMIT = 3;
const MAX_CODE_ATTEMPTS = 5;
const invalidCodeMessage = "O código é inválido ou expirou. Solicite um novo login.";
type Database = typeof db;
type SendCode = (email: string, name: string, code: string) => Promise<void>;
type LoginRole = "admin" | "learner";

function secret() {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32)
    throw new PortalError(503, "A verificação de login está temporariamente indisponível.");
  return value;
}

function codeHash(personId: string, code: string) {
  return createHmac("sha256", secret()).update(`one-login-verification:${personId}:${code}`).digest("hex");
}

function matchesCode(expectedHash: string, personId: string, code: string) {
  const actual = Buffer.from(codeHash(personId, code), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character]!);
}

export async function sendLoginVerificationEmail(
  email: string,
  name: string,
  code: string,
  fetcher: typeof fetch = fetch,
) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from || /[\r\n]/.test(from))
    throw new PortalError(503, "O envio de e-mail está temporariamente indisponível.");
  const safeName = escapeHtml(name.trim() || "colaborador");
  let response: Response;
  try {
    response = await fetcher(RESEND_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [email],
        subject: "Código para entrar no Portal de Treinamentos ONE",
        text: [
          `Olá, ${name.trim() || "colaborador"}.`,
          "",
          "Use este código para validar seu acesso ao Portal de Treinamentos ONE:",
          code,
          "",
          "O código expira em 10 minutos e só pode ser usado uma vez.",
          "Se você não tentou entrar, ignore este e-mail.",
        ].join("\n"),
        html: `<!doctype html><html lang="pt-BR"><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2937"><p>Olá, ${safeName}.</p><p>Use este código para validar seu acesso ao Portal de Treinamentos ONE:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>O código expira em 10 minutos e só pode ser usado uma vez.</p><p>Se você não tentou entrar, ignore este e-mail.</p></body></html>`,
      }),
      signal: AbortSignal.timeout(MAIL_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new PortalError(503, "O envio de e-mail está temporariamente indisponível.");
  }
  if (!response.ok) throw new PortalError(503, "O envio de e-mail está temporariamente indisponível.");
}

export async function beginPortalLogin(
  email: string,
  password: string,
  role: LoginRole,
  database: Database = db,
  sendCode: SendCode = sendLoginVerificationEmail,
  now = Date.now(),
) {
  const [person] = await database.select().from(people).where(eq(people.email, email));
  if (!person || !canAuthenticatePortalPerson(person, role) ||
    !passwordMatches(password, person.passwordHash))
    throw new PortalError(401, "E-mail, senha ou perfil inválidos.");
  await requestLoginVerification(person.id, database, sendCode, now);
  return { verificationRequired: true as const };
}

export async function requestLoginVerification(
  personId: string,
  database: Database = db,
  sendCode: SendCode = sendLoginVerificationEmail,
  now = Date.now(),
  generateCode: () => string = () => randomInt(0, 100_000_000).toString().padStart(8, "0"),
) {
  const code = generateCode();
  const digest = codeHash(personId, code);
  const challenge = await database.transaction(async tx => {
    // Lock the account first so concurrent login attempts cannot bypass the cooldown.
    const [person] = await tx.select().from(people).where(eq(people.id, personId)).for("update");
    if (!person || !person.active)
      throw new PortalError(401, "E-mail, senha ou perfil inválidos.");
    const [existing] = await tx.select().from(loginVerifications)
      .where(eq(loginVerifications.personId, person.id)).for("update");
    if (existing && now - existing.createdAt.getTime() < CODE_COOLDOWN_MS)
      throw new PortalError(429, "Aguarde um minuto antes de solicitar outro código.");
    const inWindow = existing && now - existing.windowStartedAt.getTime() < REQUEST_WINDOW_MS;
    const requestCount = inWindow ? existing.requestCount + 1 : 1;
    if (requestCount > REQUEST_LIMIT)
      throw new PortalError(429, "Muitos códigos solicitados. Tente novamente em 15 minutos.");
    const values = {
      personId: person.id,
      codeHash: digest,
      expiresAt: new Date(now + CODE_TTL_MS),
      attempts: 0,
      requestCount,
      windowStartedAt: inWindow ? existing.windowStartedAt : new Date(now),
      createdAt: new Date(now),
    };
    if (existing) await tx.update(loginVerifications).set(values).where(eq(loginVerifications.personId, person.id));
    else await tx.insert(loginVerifications).values(values);
    return { person, email: person.email, name: person.name };
  });
  try {
    await sendCode(challenge.email, challenge.name, code);
  } catch (error) {
    await database.delete(loginVerifications).where(and(
      eq(loginVerifications.personId, personId),
      eq(loginVerifications.codeHash, digest),
    ));
    logger.warn({ providerFailure: error instanceof PortalError ? "CONFIGURATION" : "SEND_FAILED" },
      "Login verification email was not sent");
    throw new PortalError(503, "Não foi possível enviar o código agora. Tente novamente mais tarde.");
  }
}

export async function verifyLoginCode(
  email: string,
  code: string,
  database: Database = db,
  now = Date.now(),
): Promise<Person> {
  const outcome = await database.transaction(async tx => {
    const [person] = await tx.select().from(people)
      .where(and(eq(people.email, email), eq(people.active, true))).for("update");
    if (!person) return null;
    const [challenge] = await tx.select().from(loginVerifications)
      .where(eq(loginVerifications.personId, person.id)).for("update");
    if (!challenge) return null;
    if (challenge.expiresAt.getTime() <= now || challenge.attempts >= MAX_CODE_ATTEMPTS) {
      if (challenge.expiresAt.getTime() <= now)
        await tx.delete(loginVerifications).where(eq(loginVerifications.personId, person.id));
      return null;
    }
    if (!matchesCode(challenge.codeHash, person.id, code)) {
      await tx.update(loginVerifications).set({ attempts: challenge.attempts + 1 })
        .where(eq(loginVerifications.personId, person.id));
      return null;
    }
    await tx.delete(loginVerifications).where(eq(loginVerifications.personId, person.id));
    return person;
  });
  if (!outcome) throw new PortalError(401, invalidCodeMessage);
  return outcome;
}
