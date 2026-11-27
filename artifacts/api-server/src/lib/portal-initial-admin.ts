import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, people, sessions, trainings, enrollments, auditLogs, lockPortalTransaction } from "@workspace/db";
import { initialAdminBootstrapEnabled, passwordHash, passwordMatches } from "./portal-domain";
import { logger } from "./logger";
import { cleanInitialContent } from "./portal-transition-content";

const migration = "portal-real-access-v1";
const learnerCredentialMigration = "portal-test-learner-credential-v1";
export type TransitionOptions = { enabled: boolean; password?: string; learnerPassword?: string; dryRun?: boolean };

/** An explicit, all-or-nothing transition; never reads credentials after completion. */
export async function transitionPortal(database: typeof db, options: TransitionOptions) {
  const targetEmail = process.env["PORTAL_INITIAL_ADMIN_EMAIL"]?.trim().toLowerCase();
  return database.transaction(async tx => {
    await lockPortalTransaction(tx, "bootstrap");
    const [done] = await tx.select().from(auditLogs).where(eq(auditLogs.action, migration)).limit(1);
    const accounts = await tx.select().from(people).for("update");
    const legacy = accounts.find(p => p.id === "demo-admin");
    const learner = accounts.find(p => p.id === "demo-learner");
    const [learnerSecured] = await tx.select().from(auditLogs).where(eq(auditLogs.action, learnerCredentialMigration)).limit(1);
    if (done && (learnerSecured || !learner)) return { applied: false, alreadyCompleted: true };
    if (!options.enabled) {
      if (legacy || learner) throw new Error("Portal transition required. Run the authorized dry-run and apply procedure before starting the API.");
      return { applied: false, alreadyCompleted: false };
    }
    if (!targetEmail) throw new Error("Transition requires PORTAL_INITIAL_ADMIN_EMAIL.");
    let learnerPassword: string | undefined;
    if (learner && !learnerSecured) {
      if (learner.role !== "learner" || learner.email !== "learner@demo.invalid")
        throw new Error("Transition stopped: the legacy learner identity was changed. Resolve the account conflict without deleting records.");
      const credential = z.string().min(8).max(128).safeParse(options.learnerPassword);
      if (!credential.success)
        throw new Error("Transition requires PORTAL_TEST_LEARNER_PASSWORD as an environment variable, with 8 to 128 characters.");
      if (passwordMatches(credential.data, learner.passwordHash) || accounts.some(p => p.role === "admin" && passwordMatches(credential.data, p.passwordHash)) ||
        credential.data === options.password)
        throw new Error("Use a new learner password, different from the legacy learner and administrator passwords.");
      learnerPassword = credential.data;
    }
    // Upgrade an already-applied transition without resetting the administrator.
    if (done) {
      const admin = accounts.find(p => p.id === done.adminId && p.role === "admin");
      if (!admin) throw new Error("Transition stopped: the original administrator is unavailable. Resolve the identity conflict.");
      const summary = { applied: !options.dryRun, alreadyCompleted: false, learnerCredentialRotated: !!learnerPassword, historicalRecordsChanged: 0 };
      if (!options.dryRun && learner && learnerPassword) {
        await tx.update(people).set({ passwordHash: passwordHash(learnerPassword), mustChangePassword: true }).where(eq(people.id, learner.id));
        await tx.delete(sessions).where(eq(sessions.personId, learner.id));
        await tx.insert(auditLogs).values({ id: randomUUID(), adminId: admin.id, action: learnerCredentialMigration, targetId: learner.id });
      }
      return summary;
    }
    if (legacy && (legacy.role !== "admin" || legacy.email !== "admin@demo.invalid"))
      throw new Error("Transition stopped: the legacy identity was changed. Resolve the account conflict without deleting records.");
    if (accounts.some(p => p.email.toLowerCase() === targetEmail || (p.role === "admin" && p.id !== legacy?.id)))
      throw new Error("Transition stopped: an administrator or the target email already exists. Reconcile identities with the responsible operator; no account was overwritten.");
    const password = z.string().min(8).max(128).safeParse(options.password);
    if (!password.success)
      throw new Error("Transition requires PORTAL_INITIAL_ADMIN_PASSWORD as an environment variable, with 8 to 128 characters.");
    if (legacy && passwordMatches(password.data, legacy.passwordHash))
      throw new Error("Use a new administrator password, different from the legacy administrator password.");
    const courses = await tx.select().from(trainings).for("update");
    const markedPeople = accounts.filter(p => p.isDemo).length;
    const markedEnrollments = await tx.select({ id: enrollments.id }).from(enrollments).where(eq(enrollments.isDemo, true));
    const edited = courses.filter(c => cleanInitialContent(c.content).changed);
    const summary = {
      applied: !options.dryRun, alreadyCompleted: false, preservedAdminIdentity: !!legacy,
      peopleMarkers: markedPeople, enrollmentMarkers: markedEnrollments.length,
      trainingMarkers: courses.filter(c => c.isDemo).length, editableContents: edited.map(c => c.id),
      learnerCredentialRotated: !!learnerPassword,
      // Snapshots, progress, responses, certificates and stored files are never updated here.
      historicalRecordsChanged: 0,
    };
    if (options.dryRun) return summary;
    const adminId = legacy?.id ?? randomUUID();
    if (legacy) {
      await tx.update(people).set({
        email: targetEmail, passwordHash: passwordHash(password.data),
        mustChangePassword: true, active: true, isDemo: false,
      }).where(eq(people.id, adminId));
      await tx.delete(sessions).where(eq(sessions.personId, adminId));
    } else {
      await tx.insert(people).values({
        id: adminId, name: "Administrador ONE", email: targetEmail, role: "admin",
        passwordHash: passwordHash(password.data), mustChangePassword: true, active: true,
      });
    }
    if (learner && learnerPassword) {
      await tx.update(people).set({ passwordHash: passwordHash(learnerPassword), mustChangePassword: true }).where(eq(people.id, learner.id));
      await tx.delete(sessions).where(eq(sessions.personId, learner.id));
      await tx.insert(auditLogs).values({ id: randomUUID(), adminId, action: learnerCredentialMigration, targetId: learner.id });
    }
    await tx.update(people).set({ isDemo: false }).where(eq(people.isDemo, true));
    await tx.update(trainings).set({ isDemo: false }).where(eq(trainings.isDemo, true));
    await tx.update(enrollments).set({ isDemo: false }).where(eq(enrollments.isDemo, true));
    for (const course of edited)
      await tx.update(trainings).set({ content: cleanInitialContent(course.content).content }).where(eq(trainings.id, course.id));
    await tx.insert(auditLogs).values({
      id: randomUUID(), adminId, action: migration, targetId: JSON.stringify(summary),
    });
    return summary;
  });
}

export async function provisionInitialPortalAdmin() {
  const result = await transitionPortal(db, {
    enabled: initialAdminBootstrapEnabled(), password: process.env["PORTAL_INITIAL_ADMIN_PASSWORD"],
    learnerPassword: process.env["PORTAL_TEST_LEARNER_PASSWORD"],
  });
  if (result.applied) logger.info({ summary: result }, "Portal transition completed; initial password change required.");
  return result.applied;
}
