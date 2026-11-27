import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { db, pool, people, sessions, trainings, enrollments, certificates, feedbacks, auditLogs } from "@workspace/db";
import { transitionPortal } from "./portal-initial-admin";
import { canAuthenticatePortalPerson, passwordHash, passwordMatches } from "./portal-domain";
import { cleanInitialContent } from "./portal-transition-content";

process.env.PORTAL_INITIAL_ADMIN_EMAIL = "admin@example.invalid";

after(async () => { await pool.end(); });
// Each test uses an isolated transactional schema with production table shapes,
// then rolls it back. No existing identity or learning record is touched.
async function isolated(run: (database: typeof db) => Promise<void>) {
  const rollback = new Error("fixture rollback");
  try {
    await db.transaction(async tx => {
      const schema = `transition_${randomUUID().replaceAll("-", "")}`;
      await tx.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
      for (const name of ["one_people", "one_sessions", "one_trainings", "one_enrollments", "one_certificates", "one_feedbacks", "one_audit_logs"])
        await tx.execute(sql.raw(`CREATE TABLE "${schema}"."${name}" (LIKE public."${name}" INCLUDING ALL)`));
      await tx.execute(sql.raw(`ALTER TABLE "${schema}"."one_enrollments" ADD COLUMN IF NOT EXISTS invitation_sending_at timestamptz`));
      await tx.execute(sql.raw(`SET LOCAL search_path TO "${schema}"`));
      await run(tx as unknown as typeof db);
      throw rollback;
    });
  } catch (err) { if (err !== rollback) throw err; }
}
const oldPassword = "FixtureOldOnly!";
const newPassword = "FixtureNewOnly!";
const learnerPassword = "FixtureLearnerNew!";
const snapshot = { title: "Histórico", quiz: [], modules: [], notes: ["O percurso é demonstrativo; canais e políticas oficiais devem ser consultados nos sistemas internos."] };
async function seed(database: typeof db) {
  await database.insert(people).values([
    { id: "demo-admin", name: "Fixture admin", email: "admin@demo.invalid", role: "admin", passwordHash: passwordHash(oldPassword), isDemo: true },
    { id: "demo-learner", name: "Example learner", email: "learner@demo.invalid", role: "learner", passwordHash: passwordHash(oldPassword), isDemo: true },
  ]);
  await database.insert(sessions).values({ tokenHash: "old-session", personId: "demo-admin", expiresAt: new Date(Date.now() + 60000) });
  await database.insert(sessions).values({ tokenHash: "old-learner-session", personId: "demo-learner", expiresAt: new Date(Date.now() + 60000) });
  await database.insert(trainings).values({ id: "course", content: snapshot, isDemo: true });
  await database.insert(enrollments).values({
    id: "enrollment", personId: "demo-learner", trainingId: "course", content: snapshot, isDemo: true,
    completedLessons: ["prefilled"], answers: [0], score: 100, quizAttempts: 1, activeSeconds: 17,
    quizHistory: [{ score: 100 }], completedAt: new Date("2026-01-01T12:00:00Z"),
  });
  await database.insert(certificates).values({ id: "cert", enrollmentId: "enrollment", recipient: "Mariana Costa", training: "Histórico", department: "Original", duration: "1h" });
  await database.insert(feedbacks).values({ id: "feedback", enrollmentId: "enrollment", rating: 5, comment: "Original" });
}
test("transition preserves evidence and identities but revokes both publicly known fixture credentials", async () => isolated(async database => {
  await seed(database);
  const before = (await database.select().from(enrollments))[0];
  const certBefore = await database.select().from(certificates);
  const feedbackBefore = await database.select().from(feedbacks);
  const dry = await transitionPortal(database, { enabled: true, dryRun: true, password: newPassword, learnerPassword });
  assert.equal(dry.applied, false);
  assert.equal((await database.select().from(sessions)).length, 2);
  assert.equal((await database.select().from(people).where(eq(people.id, "demo-admin")))[0].email, "admin@demo.invalid");
  assert.equal((await transitionPortal(database, { enabled: true, password: newPassword, learnerPassword })).applied, true);
  const admin = (await database.select().from(people).where(eq(people.id, "demo-admin")))[0];
  assert.equal(admin.email, "admin@example.invalid");
  assert.equal(admin.mustChangePassword, true);
  assert.equal(passwordMatches(oldPassword, admin.passwordHash), false);
  assert.equal(passwordMatches(newPassword, admin.passwordHash), true);
  assert.equal((await database.select().from(sessions)).length, 0);
  const learner = (await database.select().from(people).where(eq(people.id, "demo-learner")))[0];
  assert.equal(canAuthenticatePortalPerson(learner, "learner"), true);
  assert.equal(passwordMatches(oldPassword, learner.passwordHash), false);
  assert.equal(passwordMatches(learnerPassword, learner.passwordHash), true);
  assert.equal(learner.mustChangePassword, true);
  assert.equal(learner.active, true);
  assert.deepEqual((await database.select().from(enrollments))[0], { ...before, isDemo: false });
  assert.deepEqual(await database.select().from(certificates), certBefore);
  assert.deepEqual(await database.select().from(feedbacks), feedbackBefore);
  assert.notDeepEqual((await database.select().from(trainings))[0].content, snapshot);
  // Repeated application and restart do not need a secret or reset passwords/content.
  await database.update(people).set({ passwordHash: passwordHash("ChangedByUser!"), mustChangePassword: false }).where(eq(people.id, admin.id));
  await database.update(people).set({ passwordHash: passwordHash("ChangedByLearner!"), mustChangePassword: false }).where(eq(people.id, learner.id));
  assert.equal((await transitionPortal(database, { enabled: true })).alreadyCompleted, true);
  assert.equal((await transitionPortal(database, { enabled: false })).alreadyCompleted, true);
  const unchanged = (await database.select().from(people).where(eq(people.id, admin.id)))[0];
  assert.equal(passwordMatches("ChangedByUser!", unchanged.passwordHash), true);
  assert.equal(unchanged.mustChangePassword, false);
  const learnerUnchanged = (await database.select().from(people).where(eq(people.id, learner.id)))[0];
  assert.equal(passwordMatches("ChangedByLearner!", learnerUnchanged.passwordHash), true);
  assert.equal(learnerUnchanged.mustChangePassword, false);
  assert.equal((await database.select().from(auditLogs)).length, 2);
}));
test("conflicts stop the whole transition without overwriting accounts or revoking sessions", async () => isolated(async database => {
  await seed(database);
  for (const email of ["admin@example.invalid", "other@fixture.invalid"]) {
    await database.insert(people).values({ id: "conflict", name: "Fixture", email, role: email.startsWith("other") ? "admin" : "learner", passwordHash: passwordHash(oldPassword) });
    await assert.rejects(transitionPortal(database, { enabled: true, password: newPassword, learnerPassword }), /already exists/);
    assert.equal((await database.select().from(sessions)).length, 2);
    assert.equal((await database.select().from(auditLogs)).length, 0);
    await database.delete(people).where(eq(people.id, "conflict"));
  }
}));
test("explicit authorization and valid password are required; failed transition leaves no changes", async () => isolated(async database => {
  await seed(database);
  await assert.rejects(transitionPortal(database, { enabled: false, password: newPassword }), /required/);
  for (const password of [undefined, "short"])
    await assert.rejects(transitionPortal(database, { enabled: true, password, learnerPassword }), /Secrets/);
  for (const invalid of [undefined, "short", oldPassword, newPassword])
    await assert.rejects(transitionPortal(database, { enabled: true, password: newPassword, learnerPassword: invalid }));
  await assert.rejects(transitionPortal(database, { enabled: true, password: oldPassword, learnerPassword }), /administrator password/);
  assert.equal((await database.select().from(sessions)).length, 2);
  assert.equal((await database.select().from(auditLogs)).length, 0);
}));
test("editorial migration only replaces exact initial text and never mutates its source", () => {
  const original = structuredClone(snapshot);
  assert.equal(cleanInitialContent(snapshot).changed, true);
  assert.deepEqual(snapshot, original);
  assert.equal(cleanInitialContent({ notes: ["Texto editado pela empresa"] }).changed, false);
});
test("an error at the last write rolls back credentials, sessions, markers and content", async () => isolated(async database => {
  await seed(database);
  await database.execute(sql`ALTER TABLE one_audit_logs ADD CONSTRAINT reject_transition CHECK (action <> 'portal-real-access-v1')`);
  const before = await database.select().from(people);
  await assert.rejects(transitionPortal(database, { enabled: true, password: newPassword, learnerPassword }));
  assert.deepEqual(await database.select().from(people), before);
  assert.equal((await database.select().from(sessions)).length, 2);
  assert.equal((await database.select().from(enrollments))[0].isDemo, true);
  assert.deepEqual((await database.select().from(trainings))[0].content, snapshot);
}));
test("empty portal provisioning accepts the same eight-character minimum as normal registration", async () => isolated(async database => {
  assert.equal((await transitionPortal(database, { enabled: true, password: "Test123!" })).applied, true);
  const [admin] = await database.select().from(people);
  assert.equal(admin.email, "admin@example.invalid");
  assert.equal(admin.mustChangePassword, true);
  assert.equal(passwordMatches("Test123!", admin.passwordHash), true);
  assert.equal((await database.select().from(certificates)).length, 0);
}));
test("upgrade rotates the legacy learner only, revokes her sessions and is repeatable without secrets", async () => isolated(async database => {
  await seed(database);
  await database.update(people).set({ email: "admin@example.invalid", passwordHash: passwordHash(newPassword), mustChangePassword: false, isDemo: false }).where(eq(people.id, "demo-admin"));
  await database.insert(auditLogs).values({ id: "previous-migration", adminId: "demo-admin", action: "portal-real-access-v1" });
  const adminBefore = (await database.select().from(people).where(eq(people.id, "demo-admin")))[0];
  const enrollmentBefore = await database.select().from(enrollments);
  await assert.rejects(transitionPortal(database, { enabled: false, learnerPassword }), /required/);
  await assert.rejects(transitionPortal(database, { enabled: true }), /PORTAL_TEST_LEARNER_PASSWORD/);
  const dryRun = await transitionPortal(database, { enabled: true, dryRun: true, learnerPassword });
  assert.equal(dryRun.applied, false);
  assert.equal((await database.select().from(sessions)).length, 2);
  // Failure at the final audit write must undo the password and session changes.
  await database.execute(sql`ALTER TABLE one_audit_logs ADD CONSTRAINT reject_rotation CHECK (action <> 'portal-test-learner-credential-v1')`);
  await assert.rejects(transitionPortal(database, { enabled: true, learnerPassword }));
  const [oldLearner] = await database.select().from(people).where(eq(people.id, "demo-learner"));
  assert.equal(passwordMatches(oldPassword, oldLearner.passwordHash), true);
  assert.equal((await database.select().from(sessions)).length, 2);
  await database.execute(sql`ALTER TABLE one_audit_logs DROP CONSTRAINT reject_rotation`);
  assert.equal((await transitionPortal(database, { enabled: true, learnerPassword })).applied, true);
  const [learner] = await database.select().from(people).where(eq(people.id, "demo-learner"));
  assert.equal(learner.active, true);
  assert.equal(learner.mustChangePassword, true);
  assert.equal(passwordMatches(oldPassword, learner.passwordHash), false);
  assert.equal(passwordMatches(learnerPassword, learner.passwordHash), true);
  assert.deepEqual((await database.select().from(sessions)).map(row => row.personId), ["demo-admin"]);
  assert.deepEqual((await database.select().from(people).where(eq(people.id, "demo-admin")))[0], adminBefore);
  assert.deepEqual(await database.select().from(enrollments), enrollmentBefore);
  assert.equal((await transitionPortal(database, { enabled: false })).alreadyCompleted, true);
  assert.equal((await transitionPortal(database, { enabled: true })).alreadyCompleted, true);
  assert.equal((await database.select().from(auditLogs)).length, 2);
}));
test("concurrent instances commit a single transition without resetting the winner's password", async () => {
  const schema = `transition_${randomUUID().replaceAll("-", "")}`;
  const first = await pool.connect();
  const second = await pool.connect();
  try {
    await first.query(`CREATE SCHEMA "${schema}"`);
    for (const name of ["one_people", "one_sessions", "one_trainings", "one_enrollments", "one_certificates", "one_feedbacks", "one_audit_logs"])
      await first.query(`CREATE TABLE "${schema}"."${name}" (LIKE public."${name}" INCLUDING ALL)`);
    await first.query(`ALTER TABLE "${schema}"."one_enrollments" ADD COLUMN IF NOT EXISTS invitation_sending_at timestamptz`);
    await first.query(`SET search_path TO "${schema}"`);
    await second.query(`SET search_path TO "${schema}"`);
    const d1 = drizzle(first) as unknown as typeof db;
    const d2 = drizzle(second) as unknown as typeof db;
    await seed(d1);
    const results = await Promise.all([
      transitionPortal(d1, { enabled: true, password: newPassword, learnerPassword }),
      transitionPortal(d2, { enabled: true, password: "OtherFixturePassword!", learnerPassword: "OtherLearnerFixture!" }),
    ]);
    assert.equal(results.filter(r => r.applied).length, 1);
    assert.equal(results.filter(r => r.alreadyCompleted).length, 1);
    assert.equal((await d1.select().from(auditLogs)).length, 2);
    const [admin] = await d1.select().from(people).where(eq(people.id, "demo-admin"));
    const winnerPassword = results[0].applied ? newPassword : "OtherFixturePassword!";
    assert.equal(passwordMatches(winnerPassword, admin.passwordHash), true);
  } finally {
    await first.query("RESET search_path");
    await second.query("RESET search_path");
    await first.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    first.release();
    second.release();
  }
});
