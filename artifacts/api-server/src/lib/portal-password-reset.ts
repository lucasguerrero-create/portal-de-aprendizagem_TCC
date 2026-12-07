import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, lt } from "drizzle-orm";
import { db, passwordResetLimits, passwordResets, people, sessions, lockPortalTransaction } from "@workspace/db";
import { passwordHash, PortalError } from "./portal-domain";
import { logger } from "./logger";
import { portalPublicBaseUrl } from "./portal-certificate";

const RESEND_API_URL = "https://api.resend.com";
const CODE_TTL_MS = 10 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const REQUEST_LIMIT = 3;
const REQUESTER_LIMIT = 20;
const REQUEST_WINDOW_MS = 15 * 60_000;
const REQUEST_LIMIT_RETENTION_MS = 24 * 60 * 60_000;
const MAIL_REQUEST_TIMEOUT_MS = 10_000;
const invalidCodeMessage = "O código é inválido ou expirou. Solicite outro código.";
const EMAIL_LOGO_BASE64 = readFileSync(new URL("./assets/one-email-logo.png", import.meta.url)).toString("base64");
type Database = typeof db;
type MailCode = (recipient: string, code: string, recipientName: string) => Promise<void>;
type ResendEmailMessage = {
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: string; content_id: string }[];
};

class ResendApiError extends Error {
  constructor(readonly providerStatus?: number) {
    super("Resend API request failed");
    this.name = "ResendApiError";
  }
}

function getSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32)
    throw new PortalError(503, "A recuperação de senha está temporariamente indisponível.");
  return secret;
}

function keyedHash(value: string, secret = getSecret()) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function resetCodeHash(email: string, code: string, secret = getSecret()) {
  return keyedHash(`one-password-reset:${email}:${code}`, secret);
}

function matchesCode(expectedHash: string, email: string, code: string) {
  const actual = Buffer.from(resetCodeHash(email, code), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function consumeRequestBucket(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], bucketHash: string, limit: number, now: number) {
  const [bucket] = await tx.select().from(passwordResetLimits)
    .where(eq(passwordResetLimits.bucketHash, bucketHash))
    .for("update");
  const resetWindow = !bucket || now - bucket.windowStartedAt.getTime() >= REQUEST_WINDOW_MS;
  const count = resetWindow ? 1 : bucket.count + 1;
  const values = {
    bucketHash,
    count,
    windowStartedAt: resetWindow ? new Date(now) : bucket.windowStartedAt,
  };
  if (bucket) await tx.update(passwordResetLimits).set(values).where(eq(passwordResetLimits.bucketHash, bucketHash));
  else await tx.insert(passwordResetLimits).values(values);
  return count > limit;
}

async function enforceRequestLimit(email: string, requester: string, database: Database, now = Date.now()) {
  return database.transaction(async tx => {
    await lockPortalTransaction(tx, "password-reset-limits");
    await tx.delete(passwordResetLimits)
      .where(lt(passwordResetLimits.windowStartedAt, new Date(now - REQUEST_LIMIT_RETENTION_MS)));
    const emailLimited = await consumeRequestBucket(tx, keyedHash(`one-password-reset-email:${email}`), REQUEST_LIMIT, now);
    const requesterLimited = await consumeRequestBucket(tx, keyedHash(`one-password-reset-requester:${requester}`), REQUESTER_LIMIT, now);
    return emailLimited || requesterLimited;
  });
}

function resendConfiguration() {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from || /[\r\n]/.test(from))
    throw new PortalError(503, "O envio de e-mail está temporariamente indisponível.");
  const senderDomain = from.match(/@([^@<>\s]+)>?$/)?.[1]?.toLowerCase();
  if (!senderDomain)
    throw new PortalError(503, "O envio de e-mail está temporariamente indisponível.");
  return { apiKey, from, senderDomain };
}

function passwordResetUrl() {
  try {
    return new URL("/recover-password", portalPublicBaseUrl()).toString();
  } catch {
    throw new PortalError(503, "O link de recuperação está temporariamente indisponível.");
  }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[char]!);
}

function logResendFailure(error: unknown, phase: "verify" | "send") {
  logger.warn({
    phase,
    providerStatus: error instanceof ResendApiError
      ? error.providerStatus ?? "NETWORK_ERROR"
      : error instanceof PortalError ? "CONFIGURATION" : "UNKNOWN",
  }, "Resend API operation failed");
}

async function resendRequest(path: string, init: RequestInit, apiKey: string, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetcher(`${RESEND_API_URL}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
      signal: AbortSignal.timeout(MAIL_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ResendApiError();
  }
  if (!response.ok) throw new ResendApiError(response.status);
  return response;
}

export async function verifyResendConfiguration(fetcher: typeof fetch = fetch) {
  passwordResetUrl();
  const { apiKey, senderDomain } = resendConfiguration();
  const response = await resendRequest("/domains", { method: "GET" }, apiKey, fetcher);
  let domains: { data?: Array<{ name?: unknown; status?: unknown }> };
  try {
    domains = await response.json() as typeof domains;
  } catch {
    throw new ResendApiError(response.status);
  }
  const senderDomainVerified = domains.data?.some(domain =>
    typeof domain.name === "string" &&
    domain.name.toLowerCase() === senderDomain &&
    domain.status === "verified",
  );
  if (!senderDomainVerified)
    throw new PortalError(503, "O domínio remetente ainda não está verificado no serviço de e-mail.");
}

export async function sendResendEmail(
  message: ResendEmailMessage,
  fetcher: typeof fetch = fetch,
  idempotencyKey?: string,
) {
  const { apiKey, from } = resendConfiguration();
  await resendRequest("/emails", {
    method: "POST",
    body: JSON.stringify({ from, ...message }),
    ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}),
  }, apiKey, fetcher);
}

export async function sendPasswordResetCode(
  recipient: string,
  code: string,
  recipientName: string,
  fetcher: typeof fetch = fetch,
) {
  const resetUrl = passwordResetUrl();
  const greetingName = escapeHtml(recipientName.trim() || "colaborador");
  const text = [
    `Olá, ${recipientName.trim() || "colaborador"}.`,
    "",
    "Recebemos uma solicitação para redefinir sua senha do Portal de Treinamentos ONE.",
    "",
    `Seu código de verificação é: ${code}`,
    "Ele expira em 10 minutos e só pode ser usado uma vez.",
    "",
    `Acesse o portal para inserir o código: ${resetUrl}`,
    "",
    "Se você não solicitou a redefinição, ignore esta mensagem. Sua senha atual continuará funcionando.",
    "",
    "Equipe de Treinamento ONE",
  ].join("\n");
  const html = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Código para redefinir sua senha</title></head>
<body style="margin:0;padding:0;background-color:#f2f5f8;font-family:Arial,Helvetica,sans-serif;color:#243746;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">Seu código de recuperação do Portal de Treinamentos ONE expira em 10 minutos.</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f2f5f8;">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;">
        <tr><td align="center" style="padding:0 0 22px;">
          <img src="cid:one-logo" width="160" alt="ONE Inteligência" style="display:block;width:160px;max-width:100%;height:auto;border:0;">
        </td></tr>
        <tr><td style="background:#ffffff;border:1px solid #e1e8ef;border-radius:8px;padding:36px 38px;">
          <h1 style="margin:0 0 22px;font-size:22px;line-height:1.35;color:#123f66;font-weight:700;">Redefinição de senha</h1>
          <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Olá, ${greetingName}.</p>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#435466;">Recebemos uma solicitação para redefinir sua senha do <strong>Portal de Treinamentos ONE</strong>. Use o código abaixo para continuar:</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px;background:#f3f7fb;border:1px solid #d7e4f0;border-radius:8px;">
            <tr><td align="center" style="padding:20px 12px;">
              <div style="font-size:12px;line-height:1.4;letter-spacing:1.5px;color:#52677a;font-weight:700;">CÓDIGO DE VERIFICAÇÃO</div>
              <div style="padding-top:8px;font-size:32px;line-height:1.3;letter-spacing:7px;color:#13578a;font-weight:700;">${code}</div>
            </td></tr>
          </table>
          <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#435466;">O código expira em <strong>10 minutos</strong> e só pode ser usado uma vez. Para prosseguir, abra o portal e informe o e-mail cadastrado junto com o código.</p>
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto 24px;">
            <tr><td align="center" bgcolor="#13578a" style="border-radius:5px;">
              <a href="${resetUrl}" style="display:inline-block;padding:13px 24px;color:#ffffff;text-decoration:none;font-size:15px;line-height:1.2;font-weight:700;">Abrir o portal e inserir código</a>
            </td></tr>
          </table>
          <p style="margin:0;font-size:14px;line-height:1.6;color:#435466;">Se você não solicitou esta redefinição, ignore esta mensagem. Sua senha atual continuará funcionando.</p>
        </td></tr>
        <tr><td align="center" style="padding:20px 18px 0;font-size:12px;line-height:1.6;color:#718091;">
          Este e-mail foi enviado automaticamente pelo Portal de Treinamentos ONE.<br>Por segurança, não compartilhe este código com ninguém.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  await sendResendEmail({
    to: [recipient],
    subject: "Código para redefinir sua senha - Treinamento ONE",
    text,
    html,
    attachments: [{
      filename: "logo-one.png",
      content: EMAIL_LOGO_BASE64,
      content_id: "one-logo",
    }],
  }, fetcher);
}

export async function requestPasswordReset(
  email: string,
  requester: string,
  mail: MailCode = sendPasswordResetCode,
  database: Database = db,
  verifyMail: () => Promise<void> = verifyResendConfiguration,
) {
  const secret = getSecret();
  if (await enforceRequestLimit(email, requester, database))
    throw new PortalError(429, "Muitas solicitações. Tente novamente em 15 minutos.");
  try {
    await verifyMail();
  } catch (error) {
    logResendFailure(error, "verify");
    throw new PortalError(503, "O envio de e-mail está temporariamente indisponível.");
  }
  const code = randomInt(0, 100_000_000).toString().padStart(8, "0");
  const codeHash = resetCodeHash(email, code, secret);
  const person = await database.transaction(async tx => {
    const [activePerson] = await tx.select().from(people)
      .where(and(eq(people.email, email), eq(people.active, true)))
      .for("update");
    if (!activePerson) return null;
    await tx.delete(passwordResets).where(eq(passwordResets.personId, activePerson.id));
    await tx.insert(passwordResets).values({
      personId: activePerson.id,
      codeHash,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      attempts: 0,
    });
    return activePerson;
  });
  if (!person) return { accepted: true as const };
  try {
    await mail(email, code, person.name);
  } catch (error) {
    logResendFailure(error, "send");
    await database.delete(passwordResets).where(and(
      eq(passwordResets.personId, person.id),
      eq(passwordResets.codeHash, codeHash),
    ));
    throw new PortalError(503, "O envio de e-mail falhou. Tente novamente mais tarde.");
  }
  return { accepted: true as const };
}

async function validateResetCode(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], email: string, code: string) {
  const [person] = await tx.select().from(people)
    .where(and(eq(people.email, email), eq(people.active, true)))
    .for("update");
  if (!person) return null;
  const [reset] = await tx.select().from(passwordResets)
    .where(eq(passwordResets.personId, person.id))
    .for("update");
  if (!reset) return null;
  if (reset.expiresAt.getTime() <= Date.now()) {
    await tx.delete(passwordResets).where(eq(passwordResets.personId, person.id));
    return null;
  }
  if (reset.attempts >= MAX_CODE_ATTEMPTS) {
    await tx.delete(passwordResets).where(eq(passwordResets.personId, person.id));
    return null;
  }
  if (!matchesCode(reset.codeHash, email, code)) {
    const attempts = reset.attempts + 1;
    if (attempts >= MAX_CODE_ATTEMPTS) await tx.delete(passwordResets).where(eq(passwordResets.personId, person.id));
    else await tx.update(passwordResets).set({ attempts }).where(eq(passwordResets.personId, person.id));
    return null;
  }
  return person;
}

export async function verifyPasswordResetCode(email: string, code: string, database: Database = db) {
  const person = await database.transaction(tx => validateResetCode(tx, email, code));
  if (!person) throw new PortalError(400, invalidCodeMessage);
  return { verified: true as const };
}

export async function completePasswordReset(email: string, code: string, newPassword: string, database: Database = db) {
  const person = await database.transaction(async tx => {
    const validPerson = await validateResetCode(tx, email, code);
    if (!validPerson) return null;
    await tx.update(people).set({ passwordHash: passwordHash(newPassword) })
      .where(eq(people.id, validPerson.id));
    await tx.delete(sessions).where(eq(sessions.personId, validPerson.id));
    await tx.delete(passwordResets).where(eq(passwordResets.personId, validPerson.id));
    return validPerson;
  });
  if (!person) throw new PortalError(400, invalidCodeMessage);
  return { saved: true as const };
}

export const passwordResetPolicy = {
  codeTtlMs: CODE_TTL_MS,
  maxCodeAttempts: MAX_CODE_ATTEMPTS,
  requestLimit: REQUEST_LIMIT,
  requesterLimit: REQUESTER_LIMIT,
  requestWindowMs: REQUEST_WINDOW_MS,
  invalidCodeMessage,
};

