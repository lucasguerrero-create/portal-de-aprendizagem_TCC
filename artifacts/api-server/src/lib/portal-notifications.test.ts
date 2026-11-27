import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql, eq } from "drizzle-orm";
import { db, pool, enrollments } from "@workspace/db";
import { buildTrainingNotificationEmail, sendTrainingNotifications } from "./portal-notifications";

after(async () => { await pool.end(); });

async function isolated(run: (database: typeof db) => Promise<void>) {
  const rollback = new Error("fixture rollback");
  try {
    await db.transaction(async tx => {
      const schema = `portal_notifications_${randomUUID().replaceAll("-", "")}`;
      await tx.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
      await tx.execute(sql.raw(
        `CREATE TABLE "${schema}"."one_people" (` +
        `id text PRIMARY KEY, name text NOT NULL, email text NOT NULL)`,
      ));
      await tx.execute(sql.raw(
        `CREATE TABLE "${schema}"."one_enrollments" (` +
        `id text PRIMARY KEY, person_id text NOT NULL, training_id text NOT NULL, content jsonb NOT NULL, ` +
        `due_at timestamptz, invitation_status text NOT NULL DEFAULT 'email_not_configured', invitation_sending_at timestamptz)`,
      ));
      await tx.execute(sql.raw(`SET LOCAL search_path TO "${schema}"`));
      await run(tx as unknown as typeof db);
      throw rollback;
    });
  } catch (error) { if (error !== rollback) throw error; }
}

async function createFixture(database: typeof db, label: string) {
  const personId = randomUUID();
  const enrollmentId = randomUUID();
  const title = `Treinamento ${label}`;
  await database.execute(sql`
    INSERT INTO one_people (id, name, email) VALUES (${personId}, ${`Ana ${label}`}, ${`ana-${label}@fixture.invalid`})
  `);
  await database.execute(sql`
    INSERT INTO one_enrollments (id, person_id, training_id, content, due_at)
    VALUES (${enrollmentId}, ${personId}, ${randomUUID()}, ${JSON.stringify({ title })}::jsonb, ${new Date("2026-12-10T23:59:59.999Z")})
  `);
  return { personId, enrollmentId, title };
}

async function withMailConfig(run: () => Promise<void>) {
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

test("training email escapes dynamic content and includes an optional deadline and portal link", () => {
  const withDeadline = buildTrainingNotificationEmail({
    recipientName: "Ana & <Equipe>",
    trainingName: 'Curso <script>alert("x")</script> & avançado',
    dueAt: new Date("2026-12-10T23:59:59.999Z"),
    portalUrl: "https://portal.example.test/",
  });
  assert.match(withDeadline.text, /Olá, Ana & <Equipe>/);
  assert.match(withDeadline.text, /Prazo: 10 de dezembro de 2026/);
  assert.match(withDeadline.text, /https:\/\/portal\.example\.test\//);
  assert.match(withDeadline.html, /Olá, Ana &amp; &lt;Equipe&gt;\./);
  assert.match(withDeadline.html, /Curso &lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt; &amp; avançado/);
  assert.doesNotMatch(withDeadline.html, /<script>/);
  assert.match(withDeadline.html, /Prazo: <strong>10 de dezembro de 2026<\/strong>/);
  const withoutDeadline = buildTrainingNotificationEmail({
    recipientName: "Ana",
    trainingName: "Onboarding",
    dueAt: null,
    portalUrl: "https://portal.example.test/",
  });
  assert.doesNotMatch(withoutDeadline.text, /Prazo:/);
  assert.doesNotMatch(withoutDeadline.html, /Prazo:/);
});

test("only a provider-accepted message marks the enrollment sent; failures can be retried", async () => withMailConfig(async () => isolated(async database => {
  const fixture = await createFixture(database, "retry");
  let attempts = 0;
  const first = await sendTrainingNotifications([fixture.enrollmentId], {
    database,
    verifyMail: async () => {},
    sendMail: async message => {
      attempts++;
      assert.deepEqual(message.to, ["ana-retry@fixture.invalid"]);
      assert.match(message.html, /Treinamento retry/);
      throw new Error("provider rejected");
    },
  });
  assert.equal(first[0]?.status, "failed");
  assert.equal(attempts, 1);
  let [row] = await database.select({ status: enrollments.invitationStatus }).from(enrollments)
    .where(eq(enrollments.id, fixture.enrollmentId));
  assert.equal(row.status, "failed");

  const second = await sendTrainingNotifications([fixture.enrollmentId], {
    database,
    verifyMail: async () => {},
    sendMail: async () => { attempts++; },
  });
  assert.equal(second[0]?.status, "sent");
  assert.equal(attempts, 2);
  [row] = await database.select({ status: enrollments.invitationStatus }).from(enrollments)
    .where(eq(enrollments.id, fixture.enrollmentId));
  assert.equal(row.status, "sent");

  const duplicateRetry = await sendTrainingNotifications([fixture.enrollmentId], {
    database,
    verifyMail: async () => {},
    sendMail: async () => { attempts++; },
  });
  assert.equal(duplicateRetry[0]?.status, "sent");
  assert.equal(attempts, 2, "already confirmed notifications are never resent");
})));

test("missing configuration stays pending without invoking the provider", async () => isolated(async database => {
  const fixture = await createFixture(database, "pending");
  const previousKey = process.env.RESEND_API_KEY;
  const previousFrom = process.env.RESEND_FROM_EMAIL;
  const previousUrl = process.env.PORTAL_PUBLIC_URL;
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM_EMAIL;
  delete process.env.PORTAL_PUBLIC_URL;
  let attempts = 0;
  try {
    const results = await sendTrainingNotifications([fixture.enrollmentId], {
      database,
      sendMail: async () => { attempts++; },
    });
    assert.equal(results[0]?.status, "email_not_configured");
    assert.match(results[0]?.message ?? "", /RESEND_API_KEY/);
    assert.equal(attempts, 0);
    const [row] = await database.select({ status: enrollments.invitationStatus }).from(enrollments)
      .where(eq(enrollments.id, fixture.enrollmentId));
    assert.equal(row.status, "email_not_configured");
  } finally {
    if (previousKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousKey;
    if (previousFrom === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previousFrom;
    if (previousUrl === undefined) delete process.env.PORTAL_PUBLIC_URL;
    else process.env.PORTAL_PUBLIC_URL = previousUrl;
  }
}));

test("simultaneous attempts claim one enrollment only once", async () => withMailConfig(async () => isolated(async database => {
  const fixture = await createFixture(database, "concurrent");
  let calls = 0;
  let announceStarted!: () => void;
  let releaseSend!: () => void;
  const started = new Promise<void>(resolve => { announceStarted = resolve; });
  const gate = new Promise<void>(resolve => { releaseSend = resolve; });
  const firstAttempt = sendTrainingNotifications([fixture.enrollmentId], {
    database,
    verifyMail: async () => {},
    sendMail: async () => { calls++; announceStarted(); await gate; },
  });
  await started;
  const concurrentAttempt = await sendTrainingNotifications([fixture.enrollmentId], {
    database,
    verifyMail: async () => {},
    sendMail: async () => { calls++; },
  });
  assert.equal(concurrentAttempt[0]?.status, "sending");
  assert.equal(calls, 1);
  releaseSend();
  const completed = await firstAttempt;
  assert.equal(completed[0]?.status, "sent");
  assert.equal(calls, 1);

  await database.update(enrollments).set({
    invitationStatus: "sending",
    invitationSendingAt: new Date(Date.now() - 11 * 60_000),
  }).where(eq(enrollments.id, fixture.enrollmentId));
  const recovered = await sendTrainingNotifications([fixture.enrollmentId], {
    database,
    verifyMail: async () => {},
    sendMail: async () => { calls++; },
  });
  assert.equal(recovered[0]?.status, "sent");
  assert.equal(calls, 2, "a stale in-progress claim is recoverable after its lease");
})));
