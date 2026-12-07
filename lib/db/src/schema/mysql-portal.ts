/** MySQL portal schema used only by the explicitly selected MySQL backend. */
import { sql } from "drizzle-orm";
import {
  boolean,
  datetime,
  index,
  int,
  json,
  mysqlTable,
  longtext as text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

const id = (name: string) => varchar(name, { length: 255 });
const utcDateTime = (name: string) => datetime(name, { mode: "date", fsp: 6 });
const currentUtcTimestamp = () => sql`CURRENT_TIMESTAMP(6)`;

export const mysqlDepartments = mysqlTable("one_departments", {
  id: id("id").primaryKey(),
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
});

export const mysqlPeople = mysqlTable("one_people", {
  id: id("id").primaryKey(),
  name: text("name").notNull(),
  email: varchar("email", { length: 254 }).notNull(),
  passwordHash: text("password_hash").notNull(),
  role: text("role").notNull(),
  departmentId: id("department_id").references(() => mysqlDepartments.id),
  active: boolean("active").notNull().default(true),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  isDemo: boolean("is_demo").notNull().default(false),
}, (table) => [
  uniqueIndex("one_people_email_uq").on(table.email),
]);

export const mysqlSessions = mysqlTable("one_sessions", {
  tokenHash: id("token_hash").primaryKey(),
  personId: id("person_id").notNull().references(() => mysqlPeople.id),
  expiresAt: utcDateTime("expires_at").notNull(),
});

export const mysqlPasswordResets = mysqlTable("one_password_resets", {
  personId: id("person_id").primaryKey().references(() => mysqlPeople.id),
  codeHash: id("code_hash").notNull(),
  expiresAt: utcDateTime("expires_at").notNull(),
  attempts: int("attempts").notNull().default(0),
  createdAt: utcDateTime("created_at").notNull().default(currentUtcTimestamp()),
}, (table) => [
  uniqueIndex("one_password_resets_code_hash_uq").on(table.codeHash),
]);

export const mysqlLoginVerifications = mysqlTable("one_login_verifications", {
  personId: id("person_id").primaryKey().references(() => mysqlPeople.id),
  codeHash: id("code_hash").notNull(),
  expiresAt: utcDateTime("expires_at").notNull(),
  attempts: int("attempts").notNull().default(0),
  requestCount: int("request_count").notNull().default(0),
  windowStartedAt: utcDateTime("window_started_at").notNull(),
  createdAt: utcDateTime("created_at").notNull().default(currentUtcTimestamp()),
});

export const mysqlPasswordResetLimits = mysqlTable("one_password_reset_limits", {
  bucketHash: id("bucket_hash").primaryKey(),
  count: int("count").notNull().default(0),
  windowStartedAt: utcDateTime("window_started_at").notNull(),
}, (table) => [
  index("one_password_reset_limits_window_idx").on(table.windowStartedAt),
]);

export const mysqlPersonActivity = mysqlTable("one_person_activity", {
  personId: id("person_id").primaryKey().references(() => mysqlPeople.id),
  portalSeconds: int("portal_seconds").notNull().default(0),
  creditedThrough: utcDateTime("credited_through").notNull().default(currentUtcTimestamp()),
});

export const mysqlTrainings = mysqlTable("one_trainings", {
  id: id("id").primaryKey(),
  status: text("status").notNull().default(sql`('draft')`),
  content: json("content").$type<unknown>().notNull(),
  updatedAt: utcDateTime("updated_at").notNull().default(currentUtcTimestamp()),
  isDemo: boolean("is_demo").notNull().default(false),
});

export const mysqlEnrollments = mysqlTable("one_enrollments", {
  id: id("id").primaryKey(),
  personId: id("person_id").notNull().references(() => mysqlPeople.id),
  trainingId: id("training_id").notNull().references(() => mysqlTrainings.id),
  departmentId: id("department_id").references(() => mysqlDepartments.id),
  content: json("content").$type<unknown>().notNull(),
  completedLessons: json("completed_lessons").$type<unknown[]>().notNull()
    .default(sql`(JSON_ARRAY())`),
  lessonProgress: json("lesson_progress").$type<Record<string, unknown>>().notNull()
    .default(sql`(JSON_OBJECT())`),
  answers: json("answers").$type<unknown>(),
  score: int("score"),
  completedAt: utcDateTime("completed_at"),
  assignedAt: utcDateTime("assigned_at").notNull().default(currentUtcTimestamp()),
  dueAt: utcDateTime("due_at"),
  invitationStatus: text("invitation_status").notNull().default(sql`('email_not_configured')`),
  invitationSendingAt: utcDateTime("invitation_sending_at"),
  quizAttempts: int("quiz_attempts").notNull().default(0),
  quizHistory: json("quiz_history").$type<unknown[]>().notNull()
    .default(sql`(JSON_ARRAY())`),
  activeSeconds: int("active_seconds").notNull().default(0),
  activityUpdatedAt: utcDateTime("activity_updated_at"),
  isDemo: boolean("is_demo").notNull().default(false),
}, (table) => [
  uniqueIndex("one_enrollments_person_training_uq").on(table.personId, table.trainingId),
]);

export const mysqlDeadlineReminders = mysqlTable("one_deadline_reminders", {
  id: id("id").primaryKey(),
  enrollmentId: id("enrollment_id").notNull()
    .references(() => mysqlEnrollments.id, { onDelete: "cascade" }),
  reminderType: varchar("reminder_type", { length: 32 }).notNull(),
  recipient: varchar("recipient", { length: 254 }).notNull(),
  status: varchar("status", { length: 32 }).notNull().default(sql`('pending')`),
  attemptCount: int("attempt_count").notNull().default(0),
  lastAttemptAt: utcDateTime("last_attempt_at"),
  sendingAt: utcDateTime("sending_at"),
  sentAt: utcDateTime("sent_at"),
  lastErrorCode: varchar("last_error_code", { length: 64 }),
  createdAt: utcDateTime("created_at").notNull().default(currentUtcTimestamp()),
  updatedAt: utcDateTime("updated_at").notNull().default(currentUtcTimestamp()),
}, (table) => [
  uniqueIndex("one_deadline_reminders_event_recipient_uq")
    .on(table.enrollmentId, table.reminderType, table.recipient),
  index("one_deadline_reminders_claim_idx").on(table.status, table.sendingAt),
  index("one_deadline_reminders_enrollment_idx").on(table.enrollmentId, table.reminderType),
]);

export const mysqlFeedbacks = mysqlTable("one_feedbacks", {
  id: id("id").primaryKey(),
  enrollmentId: id("enrollment_id").notNull().references(() => mysqlEnrollments.id),
  rating: int("rating").notNull(),
  comment: text("comment").notNull(),
  sentAt: utcDateTime("sent_at").notNull().default(currentUtcTimestamp()),
}, (table) => [
  uniqueIndex("one_feedbacks_enrollment_uq").on(table.enrollmentId),
]);

export const mysqlCertificates = mysqlTable("one_certificates", {
  id: id("id").primaryKey(),
  enrollmentId: id("enrollment_id").notNull().references(() => mysqlEnrollments.id),
  recipient: text("recipient").notNull(),
  training: text("training").notNull(),
  department: text("department").notNull(),
  duration: text("duration").notNull(),
  issuedAt: utcDateTime("issued_at").notNull().default(currentUtcTimestamp()),
}, (table) => [
  uniqueIndex("one_certificates_enrollment_uq").on(table.enrollmentId),
]);

export const mysqlUploads = mysqlTable("one_uploads", {
  id: id("id").primaryKey(),
  objectPath: text("object_path").notNull(),
  name: text("name").notNull(),
  contentType: text("content_type").notNull(),
  size: int("size").notNull(),
  ready: boolean("ready").notNull().default(false),
});

export const mysqlAuditLogs = mysqlTable("one_audit_logs", {
  id: id("id").primaryKey(),
  adminId: id("admin_id").notNull().references(() => mysqlPeople.id),
  action: text("action").notNull(),
  targetId: text("target_id"),
  createdAt: utcDateTime("created_at").notNull().default(currentUtcTimestamp()),
});

export const mysqlPortalSchema = {
  mysqlDepartments,
  mysqlPeople,
  mysqlSessions,
  mysqlPasswordResets,
  mysqlPasswordResetLimits,
  mysqlPersonActivity,
  mysqlTrainings,
  mysqlEnrollments,
  mysqlDeadlineReminders,
  mysqlFeedbacks,
  mysqlCertificates,
  mysqlUploads,
  mysqlAuditLogs,
};
