import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, notExists, or } from "drizzle-orm";
import {
  db, deadlineReminders, enrollments, people,
} from "@workspace/db";
import { logger } from "./logger";
import { portalPublicBaseUrl } from "./portal-certificate";
import { getTrainingNotificationConfiguration } from "./portal-notifications";
import { sendResendEmail, verifyResendConfiguration } from "./portal-password-reset";
import { PortalError, type Content } from "./portal-domain";

const DAY_MS = 24 * 60 * 60_000;
const SENDING_LEASE_MS = 10 * 60_000;
const MAX_CONCURRENT_SENDS = 5;
const MAX_EVENTS_PER_SWEEP = 500;
export const DEADLINE_REMINDER_INTERVAL_MS = 60 * 60_000;
const ADMIN_RECIPIENTS = ["ti@oneconsultoria.net", "rh@oneconsultoria.net"] as const;
const EMAIL_LOGO_BASE64 = readFileSync(new URL("./assets/one-email-logo.png", import.meta.url)).toString("base64");

export type DeadlineReminderType = "before_7_days" | "before_2_days" | "overdue";
export type DeadlineReminderStatus =
  | "pending" | "sending" | "sent" | "failed" | "email_not_configured" | "skipped";
type Database = typeof db;
type MailMessage = {
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments: { filename: string; content: string; content_id: string }[];
};
type ReminderClaim = {
  id: string;
  enrollmentId: string;
  reminderType: DeadlineReminderType;
  recipient: string;
  recipientName: string;
  trainingName: string;
  dueAt: Date;
  sendingAt: Date;
};
type ReminderFinishStatus = Extract<DeadlineReminderStatus, "sent" | "failed" | "email_not_configured">;

export type DeadlineReminderStore = {
  enqueueEligibleReminders(now: Date): Promise<void>;
  markUnconfigured(now: Date): Promise<void>;
  listClaimable(now: Date, staleBefore: Date, limit: number): Promise<string[]>;
  claim(id: string, now: Date, staleBefore: Date): Promise<ReminderClaim | null>;
  finish(claim: ReminderClaim, status: ReminderFinishStatus, errorCode: string | null, now: Date): Promise<void>;
};

export type DeadlineReminderDependencies = {
  database?: Database;
  store?: DeadlineReminderStore;
  verifyMail?: () => Promise<void>;
  sendMail?: (message: MailMessage, idempotencyKey: string) => Promise<void>;
  now?: Date;
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]!);
}

function utcDay(value: Date) {
  return Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
}

function formatDeadline(value: Date) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "long", timeZone: "UTC" }).format(value);
}

export function deadlineReminderTypesFor(
  enrollment: { dueAt: Date | null; assignedAt: Date; completedAt: Date | null },
  now: Date,
): DeadlineReminderType[] {
  if (!enrollment.dueAt || enrollment.completedAt) return [];
  const dueDay = utcDay(enrollment.dueAt);
  const assignedDay = utcDay(enrollment.assignedAt);
  const currentDay = utcDay(now);
  const kinds: DeadlineReminderType[] = [];
  for (const [days, kind] of [[7, "before_7_days"], [2, "before_2_days"]] as const) {
    const triggerDay = dueDay - days * DAY_MS;
    if (currentDay >= triggerDay && currentDay < dueDay && assignedDay <= triggerDay)
      kinds.push(kind);
  }
  if (now.getTime() > enrollment.dueAt.getTime()) kinds.push("overdue");
  return kinds;
}

export function buildDeadlineReminderEmail(input: {
  reminderType: DeadlineReminderType;
  recipientName: string;
  trainingName: string;
  dueAt: Date;
  portalUrl: string;
}) {
  const name = input.recipientName.trim() || "colaborador";
  const deadline = formatDeadline(input.dueAt);
  const heading = input.reminderType === "overdue"
    ? "Treinamento vencido"
    : input.reminderType === "before_7_days"
      ? "Faltam 7 dias para o prazo"
      : "Faltam 2 dias para o prazo";
  const instruction = input.reminderType === "overdue"
    ? "O prazo para concluir este treinamento já passou. Acesse o portal para finalizar a pendência."
    : `Conclua este treinamento até ${deadline} para cumprir o prazo.`;
  const text = [
    `Olá, ${name}.`,
    "",
    input.reminderType === "overdue"
      ? "O prazo de um treinamento atribuído a você venceu."
      : `Um treinamento atribuído a você vence ${input.reminderType === "before_7_days" ? "em 7 dias" : "em 2 dias"}.`,
    "",
    `Treinamento: ${input.trainingName}`,
    `Prazo final: ${deadline}`,
    "",
    instruction,
    `Acesse o portal: ${input.portalUrl}`,
    "",
    "Equipe de Treinamento ONE",
  ].join("\n");
  const html = `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${escapeHtml(heading)}</title></head>
<body style="margin:0;padding:0;background-color:#f2f5f8;font-family:Arial,Helvetica,sans-serif;color:#243746;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(heading)} no Portal de Treinamentos ONE.</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f2f5f8;">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;">
        <tr><td align="center" style="padding:0 0 22px;"><img src="cid:one-logo" width="160" alt="ONE Inteligência" style="display:block;width:160px;max-width:100%;height:auto;border:0;"></td></tr>
        <tr><td style="background:#ffffff;border:1px solid #e1e8ef;border-radius:8px;padding:36px 38px;">
          <h1 style="margin:0 0 22px;font-size:22px;line-height:1.35;color:#123f66;font-weight:700;">${escapeHtml(heading)}</h1>
          <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">Olá, ${escapeHtml(name)}.</p>
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#435466;">${escapeHtml(instruction)}</p>
          <div style="margin:0 0 18px;padding:18px;background:#f3f7fb;border:1px solid #d7e4f0;border-radius:8px;">
            <div style="font-size:12px;line-height:1.4;letter-spacing:1px;color:#52677a;font-weight:700;">TREINAMENTO</div>
            <div style="padding-top:8px;font-size:18px;line-height:1.5;color:#17324d;font-weight:700;">${escapeHtml(input.trainingName)}</div>
            <div style="padding-top:12px;font-size:14px;line-height:1.5;color:#435466;">Prazo final: <strong>${escapeHtml(deadline)}</strong></div>
          </div>
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto 24px;">
            <tr><td align="center" bgcolor="#13578a" style="border-radius:5px;"><a href="${escapeHtml(input.portalUrl)}" style="display:inline-block;padding:13px 24px;color:#ffffff;text-decoration:none;font-size:15px;line-height:1.2;font-weight:700;">Acessar o portal</a></td></tr>
          </table>
          <p style="margin:0;font-size:14px;line-height:1.6;color:#435466;">Entre no portal com seu e-mail corporativo para continuar.</p>
        </td></tr>
        <tr><td align="center" style="padding:20px 18px 0;font-size:12px;line-height:1.6;color:#718091;">Este e-mail foi enviado automaticamente pelo Portal de Treinamentos ONE.</td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return { subject: `${heading} - Portal ONE`, text, html };
}

function uniqueRecipients(emails: string[]) {
  const seen = new Set<string>();
  return emails.map(email => email.trim()).filter(email => {
    const key = email.toLowerCase();
    if (!email || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function createDrizzleReminderStore(database: Database): DeadlineReminderStore {
  return {
    async enqueueEligibleReminders(now) {
      const today = new Date(utcDay(now));
      const upcomingThrough = new Date(today.getTime() + 8 * DAY_MS);
      const upcoming = await database.select({ id: enrollments.id }).from(enrollments).where(and(
        isNull(enrollments.completedAt),
        isNotNull(enrollments.dueAt),
        gte(enrollments.dueAt, today),
        lte(enrollments.dueAt, upcomingThrough),
      ));
      const overdueWithoutEvent = await database.select({ id: enrollments.id }).from(enrollments).where(and(
        isNull(enrollments.completedAt),
        isNotNull(enrollments.dueAt),
        lt(enrollments.dueAt, now),
        notExists(database.select({ id: deadlineReminders.id }).from(deadlineReminders).where(and(
          eq(deadlineReminders.enrollmentId, enrollments.id),
          eq(deadlineReminders.reminderType, "overdue"),
        ))),
      ));
      const enrollmentIds = [...new Set([...upcoming, ...overdueWithoutEvent].map(row => row.id))];
      for (const enrollmentId of enrollmentIds) {
        await database.transaction(async tx => {
          const [enrollment] = await tx.select({
            id: enrollments.id,
            personId: enrollments.personId,
            dueAt: enrollments.dueAt,
            assignedAt: enrollments.assignedAt,
            completedAt: enrollments.completedAt,
            content: enrollments.content,
          }).from(enrollments).where(eq(enrollments.id, enrollmentId)).for("update");
          if (!enrollment?.dueAt || enrollment.completedAt) return;
          const [person] = await tx.select({ name: people.name, email: people.email })
            .from(people).where(eq(people.id, enrollment.personId));
          if (!person) return;
          const kinds = deadlineReminderTypesFor(enrollment, now);
          const recipients = uniqueRecipients([person.email, ...ADMIN_RECIPIENTS]);
          for (const reminderType of kinds) {
            const existing = await tx.select({ recipient: deadlineReminders.recipient })
              .from(deadlineReminders).where(and(
                eq(deadlineReminders.enrollmentId, enrollment.id),
                eq(deadlineReminders.reminderType, reminderType),
              )).for("update");
            const alreadyCreated = new Set(existing.map(row => row.recipient.toLowerCase()));
            const missing = recipients.filter(email => !alreadyCreated.has(email.toLowerCase()));
            if (!missing.length) continue;
            await tx.insert(deadlineReminders).values(missing.map(recipient => ({
              id: randomUUID(),
              enrollmentId: enrollment.id,
              reminderType,
              recipient,
              status: "pending",
              attemptCount: 0,
              createdAt: now,
              updatedAt: now,
            })));
          }
        });
      }
    },

    async markUnconfigured(now) {
      await database.update(deadlineReminders).set({
        status: "email_not_configured",
        lastErrorCode: "CONFIGURATION",
        updatedAt: now,
      }).where(inArray(deadlineReminders.status, ["pending", "failed", "email_not_configured"]));
    },

    async listClaimable(now, staleBefore, limit) {
      const rows = await database.select({ id: deadlineReminders.id }).from(deadlineReminders).where(or(
        inArray(deadlineReminders.status, ["pending", "failed", "email_not_configured"]),
        and(
          eq(deadlineReminders.status, "sending"),
          or(isNull(deadlineReminders.sendingAt), lt(deadlineReminders.sendingAt, staleBefore)),
        ),
      )).orderBy(asc(deadlineReminders.createdAt)).limit(limit);
      return rows.map(row => row.id);
    },

    async claim(id, now, staleBefore) {
      const [pointer] = await database.select({ enrollmentId: deadlineReminders.enrollmentId })
        .from(deadlineReminders).where(eq(deadlineReminders.id, id));
      if (!pointer) return null;
      return database.transaction(async tx => {
        const [enrollment] = await tx.select({
          id: enrollments.id,
          personId: enrollments.personId,
          dueAt: enrollments.dueAt,
          completedAt: enrollments.completedAt,
          content: enrollments.content,
        }).from(enrollments).where(eq(enrollments.id, pointer.enrollmentId)).for("update");
        const [event] = await tx.select().from(deadlineReminders)
          .where(eq(deadlineReminders.id, id)).for("update");
        if (!enrollment || !event || event.status === "sent" || event.status === "skipped")
          return null;
        const staleSending = event.status === "sending" &&
          (!event.sendingAt || event.sendingAt.getTime() < staleBefore.getTime());
        if (event.status === "sending" && !staleSending) return null;
        if (!["pending", "failed", "email_not_configured"].includes(event.status) && !staleSending)
          return null;
        if (enrollment.completedAt) {
          await tx.update(deadlineReminders).set({
            status: "skipped", sendingAt: null, updatedAt: now, lastErrorCode: null,
          }).where(eq(deadlineReminders.id, id));
          return null;
        }
        const [person] = await tx.select({ name: people.name }).from(people)
          .where(eq(people.id, enrollment.personId));
        if (!person || !enrollment.dueAt) return null;
        await tx.update(deadlineReminders).set({
          status: "sending",
          attemptCount: event.attemptCount + 1,
          lastAttemptAt: now,
          sendingAt: now,
          lastErrorCode: null,
          updatedAt: now,
        }).where(eq(deadlineReminders.id, id));
        const content = enrollment.content as Content;
        return {
          id: event.id,
          enrollmentId: enrollment.id,
          reminderType: event.reminderType as DeadlineReminderType,
          recipient: event.recipient,
          recipientName: person.name,
          trainingName: content.title,
          dueAt: enrollment.dueAt,
          sendingAt: now,
        };
      });
    },

    async finish(claim, status, errorCode, now) {
      await database.update(deadlineReminders).set({
        status,
        sendingAt: null,
        sentAt: status === "sent" ? now : null,
        lastErrorCode: errorCode,
        updatedAt: now,
      }).where(and(
        eq(deadlineReminders.id, claim.id),
        eq(deadlineReminders.status, "sending"),
        eq(deadlineReminders.sendingAt, claim.sendingAt),
      ));
    },
  };
}

export async function sendDueTrainingDeadlineReminders(
  dependencies: DeadlineReminderDependencies = {},
) {
  const now = dependencies.now ?? new Date();
  const store = dependencies.store ?? createDrizzleReminderStore(dependencies.database ?? db);
  const verifyMail = dependencies.verifyMail ?? verifyResendConfiguration;
  const sendMail = dependencies.sendMail ?? ((message, key) => sendResendEmail(message, fetch, key));
  await store.enqueueEligibleReminders(now);

  const configuration = await getTrainingNotificationConfiguration(verifyMail);
  if (!configuration.configured) {
    await store.markUnconfigured(now);
    return { configured: false, examined: 0, sent: 0, failed: 0 };
  }
  const portalUrl = new URL("/", portalPublicBaseUrl()).toString();
  const ids = await store.listClaimable(now, new Date(now.getTime() - SENDING_LEASE_MS), MAX_EVENTS_PER_SWEEP);
  let nextIndex = 0;
  let sent = 0;
  let failed = 0;
  const processOne = async (id: string) => {
    const claim = await store.claim(id, now, new Date(now.getTime() - SENDING_LEASE_MS));
    if (!claim) return;
    let status: ReminderFinishStatus = "sent";
    let errorCode: string | null = null;
    const email = buildDeadlineReminderEmail({
      reminderType: claim.reminderType,
      recipientName: claim.recipientName,
      trainingName: claim.trainingName,
      dueAt: claim.dueAt,
      portalUrl,
    });
    try {
      await sendMail({
        to: [claim.recipient],
        ...email,
        text: email.text,
        html: email.html,
        attachments: [{
          filename: "logo-one.png",
          content: EMAIL_LOGO_BASE64,
          content_id: "one-logo",
        }],
      }, `deadline-reminder/${claim.id}`);
      sent++;
    } catch (error) {
      status = error instanceof PortalError ? "email_not_configured" : "failed";
      errorCode = error instanceof PortalError ? "CONFIGURATION" : "PROVIDER_OR_NETWORK";
      failed++;
      logger.warn({
        phase: "training_deadline_reminder_send",
        status: errorCode,
      }, "Training deadline reminder could not be sent");
    }
    try {
      await store.finish(claim, status, errorCode, now);
    } catch {
      logger.warn({ phase: "training_deadline_reminder_persist", status: "RETRYABLE" },
        "Training deadline reminder result could not be saved; the idempotent retry remains recoverable");
    }
  };
  const worker = async () => {
    while (nextIndex < ids.length) {
      const id = ids[nextIndex++];
      await processOne(id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_SENDS, ids.length) }, worker));
  return { configured: true, examined: ids.length, sent, failed };
}

export function startTrainingDeadlineReminderScheduler() {
  const run = () => {
    void sendDueTrainingDeadlineReminders().catch(() => {
      logger.error({ phase: "training_deadline_reminder_sweep" },
        "Training deadline reminder sweep failed and will be retried");
    });
  };
  run();
  const timer = setInterval(run, DEADLINE_REMINDER_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
