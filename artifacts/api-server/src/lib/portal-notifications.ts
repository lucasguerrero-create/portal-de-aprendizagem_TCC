import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { db, enrollments, people } from "@workspace/db";
import { logger } from "./logger";
import { PortalError, type Content } from "./portal-domain";
import { portalPublicBaseUrl } from "./portal-certificate";
import { sendResendEmail, verifyResendConfiguration } from "./portal-password-reset";

const EMAIL_LOGO_BASE64 = readFileSync(new URL("./assets/one-email-logo.png", import.meta.url)).toString("base64");
const SENDING_LEASE_MS = 10 * 60_000;
const MAX_CONCURRENT_SENDS = 5;
type Database = typeof db;
type NotificationStatus = "sent" | "email_not_configured" | "failed" | "sending";
export type InvitationResult = { enrollmentId: string; status: NotificationStatus; message: string };
type EmailInput = { recipientName: string; trainingName: string; dueAt: Date | null; portalUrl: string };
type NotificationDependencies = {
  database?: Database;
  verifyMail?: () => Promise<void>;
  sendMail?: (message: { to: string[]; subject: string; text: string; html: string; attachments: { filename: string; content: string; content_id: string }[] }) => Promise<void>;
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]!);
}

function formatDeadline(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "UTC" }).format(value);
}

export function buildTrainingNotificationEmail(input: EmailInput) {
  const name = input.recipientName.trim() || "colaborador";
  const deadline = input.dueAt ? formatDeadline(input.dueAt) : null;
  const text = [
    `Olá, ${name}.`,
    "",
    "Um novo treinamento foi atribuído a você no Portal de Treinamentos ONE.",
    "",
    `Treinamento: ${input.trainingName}`,
    ...(deadline ? [`Prazo: ${deadline}`] : []),
    "",
    `Acesse o portal para começar: ${input.portalUrl}`,
    "",
    "Equipe de Treinamento ONE",
  ].join("\n");
  const html = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Novo treinamento atribuído</title></head>
<body style="margin:0;padding:0;background-color:#f2f5f8;font-family:Arial,Helvetica,sans-serif;color:#243746;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">Um novo treinamento está disponível para você no Portal ONE.</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f2f5f8;">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;">
        <tr><td align="center" style="padding:0 0 22px;"><img src="cid:one-logo" width="160" alt="ONE Inteligência" style="display:block;width:160px;max-width:100%;height:auto;border:0;"></td></tr>
        <tr><td style="background:#ffffff;border:1px solid #e1e8ef;border-radius:8px;padding:36px 38px;">
          <h1 style="margin:0 0 22px;font-size:22px;line-height:1.35;color:#123f66;font-weight:700;">Novo treinamento atribuído</h1>
          <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Olá, ${escapeHtml(name)}.</p>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#435466;">Um novo treinamento foi atribuído a você no <strong>Portal de Treinamentos ONE</strong>.</p>
          <div style="margin:0 0 18px;padding:18px;background:#f3f7fb;border:1px solid #d7e4f0;border-radius:8px;">
            <div style="font-size:12px;line-height:1.4;letter-spacing:1px;color:#52677a;font-weight:700;">TREINAMENTO</div>
            <div style="padding-top:8px;font-size:18px;line-height:1.5;color:#17324d;font-weight:700;">${escapeHtml(input.trainingName)}</div>
            ${deadline ? `<div style="padding-top:12px;font-size:14px;line-height:1.5;color:#435466;">Prazo: <strong>${escapeHtml(deadline)}</strong></div>` : ""}
          </div>
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto 24px;">
            <tr><td align="center" bgcolor="#13578a" style="border-radius:5px;"><a href="${escapeHtml(input.portalUrl)}" style="display:inline-block;padding:13px 24px;color:#ffffff;text-decoration:none;font-size:15px;line-height:1.2;font-weight:700;">Acessar o portal</a></td></tr>
          </table>
          <p style="margin:0;font-size:14px;line-height:1.6;color:#435466;">Entre no portal com seu e-mail corporativo para começar o treinamento.</p>
        </td></tr>
        <tr><td align="center" style="padding:20px 18px 0;font-size:12px;line-height:1.6;color:#718091;">Este e-mail foi enviado automaticamente pelo Portal de Treinamentos ONE.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return { text, html };
}

export async function getTrainingNotificationConfiguration(
  verifyMail: () => Promise<void> = verifyResendConfiguration,
) {
  if (!process.env.RESEND_API_KEY?.trim())
    return { configured: false, message: "Pendente: configure a variável de ambiente RESEND_API_KEY." };
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!from || /[\r\n]/.test(from))
    return { configured: false, message: "Pendente: configure RESEND_FROM_EMAIL com um remetente de domínio verificado." };
  try {
    portalPublicBaseUrl();
  } catch {
    return { configured: false, message: "Pendente: configure PORTAL_PUBLIC_URL com a URL HTTPS pública do portal." };
  }
  try {
    await verifyMail();
    return { configured: true, message: "Envio ativo: Resend, domínio remetente e URL do portal foram verificados." };
  } catch {
    return { configured: false, message: "Pendente: confira a chave, o domínio remetente verificado e a URL HTTPS do portal." };
  }
}

async function sendTrainingNotification(
  recipient: { email: string; name: string },
  input: { content: Content; dueAt: Date | null },
  sendMail: NonNullable<NotificationDependencies["sendMail"]>,
) {
  const portalUrl = new URL("/", portalPublicBaseUrl()).toString();
  const message = buildTrainingNotificationEmail({
    recipientName: recipient.name,
    trainingName: input.content.title,
    dueAt: input.dueAt,
    portalUrl,
  });
  await sendMail({
    to: [recipient.email],
    subject: "Novo treinamento atribuído - Portal ONE",
    ...message,
    attachments: [{ filename: "logo-one.png", content: EMAIL_LOGO_BASE64, content_id: "one-logo" }],
  });
}

function statusMessage(status: NotificationStatus) {
  return ({
    sent: "Envio confirmado pelo Resend.",
    email_not_configured: "Envio pendente: configure o Resend e a URL HTTPS do portal.",
    failed: "Falha no envio. Tente novamente.",
    sending: "Envio já está em andamento.",
  })[status];
}

export async function sendTrainingNotifications(
  enrollmentIds: string[],
  dependencies: NotificationDependencies = {},
): Promise<InvitationResult[]> {
  const database = dependencies.database ?? db;
  const verifyMail = dependencies.verifyMail ?? verifyResendConfiguration;
  const sendMail = dependencies.sendMail ?? (message => sendResendEmail(message));
  const ids = [...new Set(enrollmentIds)];
  if (!ids.length) return [];

  const config = await getTrainingNotificationConfiguration(verifyMail);
  if (!config.configured) {
    await database.update(enrollments).set({ invitationStatus: "email_not_configured", invitationSendingAt: null })
      .where(and(
        inArray(enrollments.id, ids),
        inArray(enrollments.invitationStatus, ["email_not_configured", "failed"]),
      ));
    return resultsForCurrentStatuses(ids, database, "email_not_configured", config.message);
  }

  const results = new Map<string, InvitationResult>();
  let nextIndex = 0;
  const processOne = async (id: string) => {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - SENDING_LEASE_MS);
    const claimed = await database.transaction(async tx => {
      const [available] = await tx.select({
        id: enrollments.id, personId: enrollments.personId,
        content: enrollments.content, dueAt: enrollments.dueAt,
      }).from(enrollments).where(and(
        eq(enrollments.id, id),
        or(
          inArray(enrollments.invitationStatus, ["email_not_configured", "failed"]),
          and(
            eq(enrollments.invitationStatus, "sending"),
            or(isNull(enrollments.invitationSendingAt), lt(enrollments.invitationSendingAt, staleBefore)),
          ),
        ),
      )).for("update");
      if (!available) return null;
      await tx.update(enrollments).set({ invitationStatus: "sending", invitationSendingAt: now })
        .where(eq(enrollments.id, id));
      return { ...available, invitationSendingAt: now };
    });
    if (!claimed) return;

    const [recipient] = await database.select({ name: people.name, email: people.email })
      .from(people).where(eq(people.id, claimed.personId));
    let status: NotificationStatus = "sent";
    let message = statusMessage(status);
    if (!recipient) {
      status = "failed";
      message = statusMessage(status);
    } else {
      try {
        await sendTrainingNotification(recipient, {
          content: claimed.content as Content,
          dueAt: claimed.dueAt,
        }, sendMail);
      } catch (error) {
        if (error instanceof PortalError) {
          status = "email_not_configured";
          message = "Pendente: confira a configuração de envio no Resend.";
        } else {
          status = "failed";
          message = statusMessage(status);
        }
        logger.warn({
          phase: "training_notification_send",
          providerStatus: error instanceof PortalError ? "CONFIGURATION" : "PROVIDER_OR_NETWORK",
        }, "Training notification could not be sent");
      }
    }

    await database.update(enrollments)
      .set({ invitationStatus: status, invitationSendingAt: null })
      .where(and(
        eq(enrollments.id, id),
        eq(enrollments.invitationStatus, "sending"),
        eq(enrollments.invitationSendingAt, claimed.invitationSendingAt!),
      ));
    results.set(id, { enrollmentId: id, status, message });
  };
  const worker = async () => {
    while (nextIndex < ids.length) {
      const id = ids[nextIndex++];
      await processOne(id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_SENDS, ids.length) }, worker));

  const unresolved = ids.filter(id => !results.has(id));
  if (unresolved.length) {
    for (const result of await resultsForCurrentStatuses(unresolved, database)) results.set(result.enrollmentId, result);
  }
  return ids.map(id => results.get(id)!).filter(Boolean);
}

async function resultsForCurrentStatuses(
  ids: string[],
  database: Database,
  overrideStatus?: NotificationStatus,
  overrideMessage?: string,
): Promise<InvitationResult[]> {
  const rows = await database.select({ id: enrollments.id, status: enrollments.invitationStatus })
    .from(enrollments).where(inArray(enrollments.id, ids));
  const byId = new Map(rows.map(row => [row.id, row.status as NotificationStatus]));
  return ids.map(enrollmentId => {
    const status = overrideStatus ?? byId.get(enrollmentId) ?? "failed";
    const message = overrideMessage ?? (byId.has(enrollmentId) ? statusMessage(status) : "Matrícula não encontrada.");
    return { enrollmentId, status, message };
  });
}
