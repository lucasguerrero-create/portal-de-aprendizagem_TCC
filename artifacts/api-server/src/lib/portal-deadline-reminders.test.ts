import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeadlineReminderEmail,
  deadlineReminderTypesFor,
  sendDueTrainingDeadlineReminders,
  DEADLINE_REMINDER_INTERVAL_MS,
  type DeadlineReminderStore,
  type DeadlineReminderType,
} from "./portal-deadline-reminders";
import { sendResendEmail } from "./portal-password-reset";

type FixtureEnrollment = {
  id: string;
  assignedAt: Date;
  dueAt: Date | null;
  completedAt: Date | null;
  name: string;
  email: string;
  trainingName: string;
};
type Event = {
  id: string;
  enrollmentId: string;
  reminderType: DeadlineReminderType;
  recipient: string;
  status: "pending" | "sending" | "sent" | "failed" | "email_not_configured" | "skipped";
  attempts: number;
  sendingAt: Date | null;
};

class FakeReminderStore implements DeadlineReminderStore {
  readonly enrollments = new Map<string, FixtureEnrollment>();
  readonly events = new Map<string, Event>();
  private nextId = 0;

  add(enrollment: FixtureEnrollment) {
    this.enrollments.set(enrollment.id, enrollment);
  }

  async enqueueEligibleReminders(now: Date) {
    for (const enrollment of this.enrollments.values()) {
      for (const reminderType of deadlineReminderTypesFor(enrollment, now)) {
        for (const recipient of [enrollment.email, "ti@oneconsultoria.net", "rh@oneconsultoria.net"]) {
          const key = `${enrollment.id}:${reminderType}:${recipient.toLowerCase()}`;
          if (this.events.has(key)) continue;
          this.events.set(key, {
            id: `event-${++this.nextId}`, enrollmentId: enrollment.id, reminderType, recipient,
            status: "pending", attempts: 0, sendingAt: null,
          });
        }
      }
    }
  }

  async markUnconfigured() {
    for (const event of this.events.values())
      if (event.status === "pending" || event.status === "failed" || event.status === "email_not_configured")
        event.status = "email_not_configured";
  }

  async listClaimable(now: Date, staleBefore: Date, limit: number) {
    return [...this.events.values()]
      .filter(event => event.status === "pending" || event.status === "failed" ||
        event.status === "email_not_configured" ||
        (event.status === "sending" && (!event.sendingAt || event.sendingAt < staleBefore)))
      .slice(0, limit).map(event => event.id);
  }

  async claim(id: string, now: Date, staleBefore: Date) {
    const event = [...this.events.values()].find(candidate => candidate.id === id);
    if (!event || event.status === "sent" || event.status === "skipped") return null;
    if (event.status === "sending" && event.sendingAt && event.sendingAt >= staleBefore) return null;
    const enrollment = this.enrollments.get(event.enrollmentId);
    if (!enrollment) return null;
    if (enrollment.completedAt) {
      event.status = "skipped";
      event.sendingAt = null;
      return null;
    }
    event.status = "sending";
    event.attempts++;
    event.sendingAt = now;
    return {
      id: event.id,
      enrollmentId: event.enrollmentId,
      reminderType: event.reminderType,
      recipient: event.recipient,
      recipientName: enrollment.name,
      trainingName: enrollment.trainingName,
      dueAt: enrollment.dueAt!,
      sendingAt: now,
    };
  }

  async finish(claim: { id: string }, status: Event["status"]) {
    const event = [...this.events.values()].find(candidate => candidate.id === claim.id);
    if (!event || event.status !== "sending") return;
    event.status = status;
    event.sendingAt = null;
  }
}

const deadline = new Date("2026-12-10T23:59:59.999Z");
const deadlineWeek = new Date("2026-12-03T00:00:00.000Z");
const deadlineTwoDays = new Date("2026-12-08T00:00:00.000Z");

function enrollment(overrides: Partial<FixtureEnrollment> = {}): FixtureEnrollment {
  return {
    id: "enrollment-1",
    assignedAt: new Date("2026-11-20T12:00:00.000Z"),
    dueAt: deadline,
    completedAt: null,
    name: "Ana",
    email: "ana@example.test",
    trainingName: "Segurança da informação",
    ...overrides,
  };
}

async function withMailConfiguration(run: () => Promise<void>) {
  const previous = {
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM_EMAIL,
    publicUrl: process.env.PORTAL_PUBLIC_URL,
  };
  process.env.RESEND_API_KEY = "re_test_only";
  process.env.RESEND_FROM_EMAIL = "Portal ONE <treinamentos@example.test>";
  process.env.PORTAL_PUBLIC_URL = "https://portal.example.test";
  try { await run(); }
  finally {
    if (previous.apiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous.apiKey;
    if (previous.from === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previous.from;
    if (previous.publicUrl === undefined) delete process.env.PORTAL_PUBLIC_URL;
    else process.env.PORTAL_PUBLIC_URL = previous.publicUrl;
  }
}

test("the schedule covers 7 days, 2 days, overdue, no deadline, and late assignments", () => {
  const assignedBefore = enrollment();
  assert.deepEqual(deadlineReminderTypesFor(assignedBefore, deadlineWeek), ["before_7_days"]);
  assert.deepEqual(deadlineReminderTypesFor(assignedBefore, deadlineTwoDays), ["before_7_days", "before_2_days"]);
  assert.deepEqual(deadlineReminderTypesFor(assignedBefore, new Date(deadline.getTime() + 1)), ["overdue"]);
  assert.deepEqual(deadlineReminderTypesFor(enrollment({ dueAt: null }), deadlineWeek), []);
  assert.deepEqual(deadlineReminderTypesFor(enrollment({
    assignedAt: new Date("2026-12-05T10:00:00.000Z"),
  }), new Date("2026-12-05T12:00:00.000Z")), []);
  assert.deepEqual(deadlineReminderTypesFor(enrollment({ completedAt: new Date() }), deadlineWeek), []);
  assert.ok(DEADLINE_REMINDER_INTERVAL_MS <= 24 * 60 * 60_000);
});

test("reminder email is distinct, Portuguese, linked, and escapes dynamic HTML", () => {
  const message = buildDeadlineReminderEmail({
    reminderType: "before_2_days",
    recipientName: "Ana <Equipe>",
    trainingName: 'Curso <script>alert("x")</script>',
    dueAt: deadline,
    portalUrl: "https://portal.example.test/",
  });
  assert.match(message.subject, /2 dias/);
  assert.match(message.text, /Prazo final: 10 de dezembro de 2026/);
  assert.match(message.text, /https:\/\/portal\.example\.test\//);
  assert.match(message.html, /Ana &lt;Equipe&gt;/);
  assert.match(message.html, /Curso &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(message.html, /<script>/);
  assert.match(buildDeadlineReminderEmail({
    reminderType: "overdue", recipientName: "Ana", trainingName: "Curso", dueAt: deadline,
    portalUrl: "https://portal.example.test/",
  }).subject, /vencido/i);
});

test("Resend receives the stable idempotency key for each individual email", async () => {
  const previous = {
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM_EMAIL,
  };
  process.env.RESEND_API_KEY = "re_test_only";
  process.env.RESEND_FROM_EMAIL = "Portal ONE <treinamentos@example.test>";
  let idempotencyKey = "";
  try {
    await sendResendEmail({
      to: ["ana@example.test"],
      subject: "Lembrete",
      text: "Lembrete",
      html: "<p>Lembrete</p>",
    }, async (_url, init) => {
      idempotencyKey = new Headers(init?.headers).get("Idempotency-Key") ?? "";
      return new Response(null, { status: 200 });
    }, "deadline-reminder/event-123");
    assert.equal(idempotencyKey, "deadline-reminder/event-123");
  } finally {
    if (previous.apiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous.apiKey;
    if (previous.from === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previous.from;
  }
});

test("each reminder is sent individually to the learner and both fixed administrators", async () =>
  withMailConfiguration(async () => {
    const store = new FakeReminderStore();
    store.add(enrollment());
    const delivered: Array<{ to: string[]; key: string }> = [];
    const result = await sendDueTrainingDeadlineReminders({
      store,
      now: deadlineWeek,
      verifyMail: async () => {},
      sendMail: async (message, key) => { delivered.push({ to: message.to, key }); },
    });
    assert.equal(result.sent, 3);
    assert.deepEqual(delivered.map(mail => mail.to).sort(), [
      ["ana@example.test"], ["rh@oneconsultoria.net"], ["ti@oneconsultoria.net"],
    ].sort((a, b) => a[0]!.localeCompare(b[0]!)));
    assert.ok(delivered.every(mail => mail.to.length === 1));
    assert.equal(new Set(delivered.map(mail => mail.key)).size, 3);
    await sendDueTrainingDeadlineReminders({
      store,
      now: deadlineWeek,
      verifyMail: async () => {},
      sendMail: async () => { throw new Error("sent events must not be sent again"); },
    });
    assert.equal(delivered.length, 3);
  }));

test("failed requests retry with the same provider idempotency key", async () =>
  withMailConfiguration(async () => {
    const store = new FakeReminderStore();
    store.add(enrollment());
    const acceptedKeys = new Set<string>();
    let calls = 0;
    const sendMail = async (_message: { to: string[] }, key: string) => {
      calls++;
      acceptedKeys.add(key);
      if (calls === 1) throw new Error("simulated lost response after acceptance");
    };
    const first = await sendDueTrainingDeadlineReminders({
      store, now: deadlineWeek, verifyMail: async () => {}, sendMail,
    });
    assert.equal(first.failed, 1);
    const second = await sendDueTrainingDeadlineReminders({
      store, now: deadlineWeek, verifyMail: async () => {}, sendMail,
    });
    assert.equal(second.sent, 1);
    assert.equal(calls, 4);
    assert.equal(acceptedKeys.size, 3, "retry reuses one idempotency key, so the provider accepts each event once");
    assert.equal([...store.events.values()].filter(event => event.status === "sent").length, 3);
  }));

test("concurrent sweeps claim each recipient event once", async () =>
  withMailConfiguration(async () => {
    const store = new FakeReminderStore();
    store.add(enrollment());
    const sends = new Set<string>();
    let calls = 0;
    const sendMail = async (_message: { to: string[] }, key: string) => {
      calls++;
      sends.add(key);
      await new Promise(resolve => setTimeout(resolve, 5));
    };
    await Promise.all([1, 2].map(() => sendDueTrainingDeadlineReminders({
      store, now: deadlineWeek, verifyMail: async () => {}, sendMail,
    })));
    assert.equal(calls, 3);
    assert.equal(sends.size, 3);
  }));

test("missing mail configuration is recoverable and completion skips remaining notices", async () => {
  const store = new FakeReminderStore();
  store.add(enrollment());
  const previous = {
    apiKey: process.env.RESEND_API_KEY,
    from: process.env.RESEND_FROM_EMAIL,
    publicUrl: process.env.PORTAL_PUBLIC_URL,
  };
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
  delete process.env.PORTAL_PUBLIC_URL;
  let calls = 0;
  try {
    const pending = await sendDueTrainingDeadlineReminders({
      store, now: deadlineWeek, sendMail: async () => { calls++; },
    });
    assert.equal(pending.configured, false);
    assert.equal(calls, 0);
    assert.ok([...store.events.values()].every(event => event.status === "email_not_configured"));
    store.enrollments.get("enrollment-1")!.completedAt = new Date("2026-12-03T15:00:00.000Z");
    await withMailConfiguration(async () => {
      const completed = await sendDueTrainingDeadlineReminders({
        store, now: deadlineWeek, verifyMail: async () => {}, sendMail: async () => { calls++; },
      });
      assert.equal(completed.sent, 0);
    });
    assert.equal(calls, 0);
    assert.ok([...store.events.values()].every(event => event.status === "skipped"));
  } finally {
    if (previous.apiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous.apiKey;
    if (previous.from === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previous.from;
    if (previous.publicUrl === undefined) delete process.env.PORTAL_PUBLIC_URL;
    else process.env.PORTAL_PUBLIC_URL = previous.publicUrl;
  }
});
