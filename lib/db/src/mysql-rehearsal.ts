/**
 * Explicit local-only backend for the rehearsal build. Never imported by the
 * normal/published bundle. No fallback to the company's MYSQL_* configuration.
 */
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { sql, type SQL } from "drizzle-orm";
import * as tables from "./schema/mysql-portal";
export const databaseBackend = "mysql";

const url = new URL(process.env.PORTAL_REHEARSAL_MYSQL_URL ?? "invalid:");
if (process.env.NODE_ENV === "production" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/one_portal_rehearsal_[a-z0-9_]+$/.test(url.pathname)) {
  throw new Error("MySQL rehearsal requires an explicit disposable loopback database.");
}
export const pool = mysql.createPool({
  uri: url.toString(), timezone: "Z", connectionLimit: 12,
});
pool.pool.on("connection", connection => {
  connection.query("SET SESSION time_zone = '+00:00'", error => {
    if (error) connection.destroy();
  });
});
export const departments = tables.mysqlDepartments;
export const people = tables.mysqlPeople;
export const sessions = tables.mysqlSessions;
export const passwordResets = tables.mysqlPasswordResets;
export const passwordResetLimits = tables.mysqlPasswordResetLimits;
export const personActivity = tables.mysqlPersonActivity;
export const trainings = tables.mysqlTrainings;
export const enrollments = tables.mysqlEnrollments;
export const deadlineReminders = tables.mysqlDeadlineReminders;
export const feedbacks = tables.mysqlFeedbacks;
export const certificates = tables.mysqlCertificates;
export const uploads = tables.mysqlUploads;
export const auditLogs = tables.mysqlAuditLogs;
export const db = drizzle(pool, { schema: {
  departments, people, sessions, passwordResets, passwordResetLimits,
  personActivity, trainings, enrollments, deadlineReminders, feedbacks, certificates, uploads, auditLogs,
}, mode: "default" });
export type Person = typeof people.$inferSelect;
export type Enrollment = typeof enrollments.$inferSelect;

export async function lockPortalTransaction(
  tx: { execute(query: SQL): PromiseLike<unknown> },
  resource: "bootstrap" | "password-reset-limits",
) {
  const result = await tx.execute(sql`SELECT name FROM one_portal_locks WHERE name = ${resource} FOR UPDATE`);
  const rows = (result as [Array<{ name: string }>, unknown])[0];
  if (!Array.isArray(rows) || rows.length !== 1)
    throw new Error("MySQL runtime lock seed is missing.");
}
