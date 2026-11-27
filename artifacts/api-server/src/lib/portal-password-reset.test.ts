import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, pool, passwordResets, people, sessions } from "@workspace/db";
import { passwordHash, passwordMatches } from "./portal-domain";
import {
  completePasswordReset,
  passwordResetPolicy,
  requestPasswordReset,
  sendPasswordResetCode,
  verifyPasswordResetCode,
  verifyResendConfiguration,
} from "./portal-password-reset";

after(async () => { await pool.end(); });

process.env.SESSION_SECRET ||= "unit-test-only-session-secret-for-password-reset";

async function isolated(run: (database: typeof db) => Promise<void>) {
  const rollback = new Error("fixture rollback");
  try {
    await db.transaction(async tx => {
      const schema = `password_reset_${randomUUID().replaceAll("-", "")}`;
      await tx.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
      for (const name of ["one_people", "one_sessions"])
        await tx.execute(sql.raw(`CREATE TABLE "${schema}"."${name}" (LIKE public."${name}" INCLUDING ALL)`));
      await tx.execute(sql.raw(
        `CREATE TABLE "${schema}"."one_password_resets" (` +
          `person_id text PRIMARY KEY REFERENCES "${schema}"."one_people"(id), ` +
          `code_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, ` +
          `attempts integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now())`,
      ));
      await tx.execute(sql.raw(
        `CREATE TABLE "${schema}"."one_password_reset_limits" (` +
          `bucket_hash text PRIMARY KEY, count integer NOT NULL DEFAULT 0, window_started_at timestamptz NOT NULL)`,
      ));
      await tx.execute(sql.raw(`SET LOCAL search_path TO "${schema}"`));
      await run(tx as unknown as typeof db);
      throw rollback;
    });
  } catch (err) { if (err !== rollback) throw err; }
}

function fixtureEmail(label: string) {
  return `reset-${label}-${randomUUID()}@example.invalid`;
}

async function addPerson(database: typeof db, email: string, id = randomUUID(), active = true) {
  await database.insert(people).values({
    id, name: "Pessoa de teste", email, role: "learner", active,
    mustChangePassword: true, passwordHash: passwordHash("SenhaTemporaria123!"),
  });
  return id;
}

function capturesCode() {
  let code = "";
  let recipientName = "";
  const send = async (_recipient: string, delivered: string, name: string) => {
    code = delivered;
    recipientName = name;
  };
  return { send, getCode: () => code, getRecipientName: () => recipientName };
}
function requestWithTestMail(email: string, requester: string, mail: (recipient: string, code: string, name: string) => Promise<void>, database: typeof db) {
  return requestPasswordReset(email, requester, mail, database, async () => {});
}

test("active accounts receive an opaque, expiring one-time code and reset revokes sessions", async () => isolated(async database => {
  const email = fixtureEmail("active");
  const personId = await addPerson(database, email);
  await database.insert(sessions).values({ tokenHash: "reset-test-session", personId, expiresAt: new Date(Date.now() + 60_000) });
  const mail = capturesCode();
  assert.deepEqual(await requestWithTestMail(email, "test-ip-active", mail.send, database), { accepted: true });
  assert.equal(mail.getRecipientName(), "Pessoa de teste");
  const code = mail.getCode();
  assert.match(code, /^\d{8}$/);
  const [stored] = await database.select().from(passwordResets).where(eq(passwordResets.personId, personId));
  assert.ok(stored);
  assert.notEqual(stored.codeHash, code);
  assert.ok(stored.expiresAt.getTime() - Date.now() <= passwordResetPolicy.codeTtlMs);
  assert.deepEqual(await verifyPasswordResetCode(email, code, database), { verified: true });

  assert.deepEqual(await completePasswordReset(email, code, "SenhaNovaSegura123!", database), { saved: true });
  const [updated] = await database.select().from(people).where(eq(people.id, personId));
  assert.equal(passwordMatches("SenhaNovaSegura123!", updated.passwordHash), true);
  assert.equal(passwordMatches("SenhaTemporaria123!", updated.passwordHash), false);
  assert.equal(updated.mustChangePassword, true, "recovery does not bypass the separate mandatory first-access change");
  assert.equal((await database.select().from(sessions).where(eq(sessions.personId, personId))).length, 0);
  assert.equal((await database.select().from(passwordResets).where(eq(passwordResets.personId, personId))).length, 0);
  await assert.rejects(verifyPasswordResetCode(email, code, database), (error: { status?: number }) => error.status === 400);
  await assert.rejects(completePasswordReset(email, code, "SenhaOutra123!", database), (error: { status?: number }) => error.status === 400);
}));

test("unknown and inactive emails receive the same generic acknowledgement without sending mail", async () => isolated(async database => {
  const inactiveEmail = fixtureEmail("inactive");
  await addPerson(database, inactiveEmail, randomUUID(), false);
  const mail = capturesCode();
  const unknown = await requestWithTestMail(fixtureEmail("unknown"), "test-ip-enumeration", mail.send, database);
  const inactive = await requestWithTestMail(inactiveEmail, "test-ip-enumeration", mail.send, database);
  assert.deepEqual(unknown, { accepted: true });
  assert.deepEqual(inactive, unknown);
  assert.equal(mail.getCode(), "");
}));

test("invalid attempts are persisted, the fifth invalidates the code, and expired codes cannot reset a password", async () => isolated(async database => {
  const email = fixtureEmail("attempts");
  const personId = await addPerson(database, email);
  await database.insert(sessions).values({ tokenHash: "attempt-test-session", personId, expiresAt: new Date(Date.now() + 60_000) });
  const mail = capturesCode();
  await requestWithTestMail(email, "test-ip-attempts", mail.send, database);
  const code = mail.getCode();
  const wrongCode = code === "00000000" ? "00000001" : "00000000";
  for (let attempt = 1; attempt <= passwordResetPolicy.maxCodeAttempts; attempt++) {
    await assert.rejects(verifyPasswordResetCode(email, wrongCode, database), (error: { status?: number }) => error.status === 400);
    const [challenge] = await database.select().from(passwordResets).where(eq(passwordResets.personId, personId));
    if (attempt < passwordResetPolicy.maxCodeAttempts) assert.equal(challenge?.attempts, attempt);
    else assert.equal(challenge, undefined);
  }
  await assert.rejects(completePasswordReset(email, code, "SenhaNovaSegura123!", database), (error: { status?: number }) => error.status === 400);
  let [person] = await database.select().from(people).where(eq(people.id, personId));
  assert.equal(passwordMatches("SenhaTemporaria123!", person.passwordHash), true);
  assert.equal((await database.select().from(sessions).where(eq(sessions.personId, personId))).length, 1);

  await requestWithTestMail(email, "test-ip-attempts", mail.send, database);
  await database.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(passwordResets.personId, personId));
  await assert.rejects(completePasswordReset(email, mail.getCode(), "SenhaNovaSegura123!", database), (error: { status?: number }) => error.status === 400);
  [person] = await database.select().from(people).where(eq(people.id, personId));
  assert.equal(passwordMatches("SenhaTemporaria123!", person.passwordHash), true);
  assert.equal((await database.select().from(sessions).where(eq(sessions.personId, personId))).length, 1);
  assert.equal((await database.select().from(passwordResets).where(eq(passwordResets.personId, personId))).length, 0);
}));

test("Resend failure removes the pending code and returns an error instead of simulating success", async () => isolated(async database => {
  const email = fixtureEmail("resend-failure");
  const personId = await addPerson(database, email);
  await assert.rejects(
    requestWithTestMail(email, "test-ip-resend-failure", async () => { throw new Error("fake transport failure"); }, database),
    (error: { status?: number; message?: string }) => error.status === 503 && !error.message?.includes(email),
  );
  assert.equal((await database.select().from(passwordResets).where(eq(passwordResets.personId, personId))).length, 0);
}));

test("password-reset request rate limit applies per email and requester", async () => isolated(async database => {
  const email = fixtureEmail("rate");
  await addPerson(database, email);
  const mail = capturesCode();
  for (let i = 0; i < passwordResetPolicy.requestLimit; i++)
    assert.deepEqual(await requestWithTestMail(email, "test-ip-rate-limit", mail.send, database), { accepted: true });
  await assert.rejects(
    requestWithTestMail(email, "test-ip-rate-limit", mail.send, database),
    (error: { status?: number }) => error.status === 429,
  );
}));

test("missing or unavailable Resend configuration produces the same failure for known and unknown addresses", async () => isolated(async database => {
  const knownEmail = fixtureEmail("mail-unavailable");
  await addPerson(database, knownEmail);
  const previousApiKey = process.env.RESEND_API_KEY;
  const previousFromEmail = process.env.RESEND_FROM_EMAIL;
  process.env.RESEND_API_KEY = "";
  process.env.RESEND_FROM_EMAIL = "";
  try {
    const knownError = await requestPasswordReset(knownEmail, "test-ip-no-mail", async () => {}, database)
      .then(() => null, error => error as { status?: number; message?: string });
    const unknownError = await requestPasswordReset(fixtureEmail("mail-unknown"), "test-ip-no-mail-2", async () => {}, database)
      .then(() => null, error => error as { status?: number; message?: string });
    assert.equal(knownError?.status, 503);
    assert.deepEqual(unknownError, knownError);
  } finally {
    if (previousApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousApiKey;
    if (previousFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previousFromEmail;
  }
}));

test("Resend checks the sender domain and sends the reset code through its transactional API", async () => {
  const previousApiKey = process.env.RESEND_API_KEY;
  const previousFromEmail = process.env.RESEND_FROM_EMAIL;
  const previousPublicUrl = process.env.PORTAL_PUBLIC_URL;
  process.env.RESEND_API_KEY = "re_test_only";
  process.env.RESEND_FROM_EMAIL = "Portal ONE <sender@example.invalid>";
  process.env.PORTAL_PUBLIC_URL = "https://portal.example.test";
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.endsWith("/domains"))
      return new Response(JSON.stringify({ data: [{ name: "example.invalid", status: "verified" }] }), { status: 200 });
    return new Response(JSON.stringify({ id: "email_test_id" }), { status: 200 });
  };
  try {
    await verifyResendConfiguration(fetcher);
    await sendPasswordResetCode("learner@example.invalid", "12345678", "Example learner", fetcher);
    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.url, "https://api.resend.com/domains");
    assert.equal(requests[0]?.init?.headers && new Headers(requests[0].init.headers).get("Authorization"), "Bearer re_test_only");
    assert.equal(requests[1]?.url, "https://api.resend.com/emails");
    const message = JSON.parse(String(requests[1]?.init?.body)) as {
      from: string;
      to: string[];
      subject: string;
      text: string;
      html: string;
      attachments: Array<{ filename: string; content: string; content_id: string }>;
    };
    assert.equal(message.from, "Portal ONE <sender@example.invalid>");
    assert.deepEqual(message.to, ["learner@example.invalid"]);
    assert.match(message.text, /12345678/);
    assert.match(message.text, /https:\/\/portal\.example\.test\/recover-password/);
    assert.equal(message.subject, "Código para redefinir sua senha - Treinamento ONE");
    assert.match(message.html, /Olá, Ana &amp; &lt;Equipe&gt;\./);
    assert.match(message.html, /12345678/);
    assert.match(message.html, /src="cid:one-logo"/);
    assert.match(message.html, /href="https:\/\/portal\.example\.test\/recover-password"/);
    assert.equal(message.attachments[0]?.filename, "logo-one.png");
    assert.equal(message.attachments[0]?.content_id, "one-logo");
    assert.ok(Buffer.from(message.attachments[0]?.content ?? "", "base64").subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    ));
  } finally {
    if (previousApiKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previousApiKey;
    if (previousFromEmail === undefined) delete process.env.RESEND_FROM_EMAIL;
    else process.env.RESEND_FROM_EMAIL = previousFromEmail;
    if (previousPublicUrl === undefined) delete process.env.PORTAL_PUBLIC_URL;
    else process.env.PORTAL_PUBLIC_URL = previousPublicUrl;
  }
});
