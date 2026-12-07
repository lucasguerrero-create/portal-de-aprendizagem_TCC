/**
 * Publishable MySQL backend, selected explicitly at BUILD and RUNTIME.
 * There is no startup DDL or data migration and no PostgreSQL fallback.
 */
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { sql, type SQL } from "drizzle-orm";
import * as tables from "./schema/mysql-portal";
import { portalMysqlOptions } from "./mysql-runtime-config";
export const databaseBackend = "mysql";

if (process.env.PORTAL_DB_BACKEND !== "mysql")
  throw new Error("Este build exige PORTAL_DB_BACKEND=mysql; nenhum banco foi aberto.");
if (!["development", "production"].includes(process.env.NODE_ENV ?? ""))
  throw new Error("Backend MySQL exige NODE_ENV=development ou production.");
const configPrefix = process.env.NODE_ENV === "production" ? "PORTAL_MYSQL" : "PORTAL_STAGING_MYSQL";
export const pool = mysql.createPool(portalMysqlOptions(process.env, configPrefix));
pool.pool.on("connection", connection => {
  connection.query("SET SESSION time_zone = '+00:00'", error => {
    if (error) connection.destroy();
  });
});
export const departments = tables.mysqlDepartments;
export const people = tables.mysqlPeople;
export const sessions = tables.mysqlSessions;
export const passwordResets = tables.mysqlPasswordResets;
export const loginVerifications = tables.mysqlLoginVerifications;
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
  departments, people, sessions, passwordResets, loginVerifications, passwordResetLimits,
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
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error("MySQL runtime lock seed is missing.");
}
