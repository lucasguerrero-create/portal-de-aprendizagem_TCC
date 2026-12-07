import { pgTable, text, boolean, timestamp, jsonb, integer, unique, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";

export const departments = pgTable("one_departments", {
  id: text("id").primaryKey(), name: text("name").notNull(), active: boolean("active").notNull().default(true),
});
export const people = pgTable("one_people", {
  id: text("id").primaryKey(), name: text("name").notNull(), email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(), role: text("role").notNull(),
  departmentId: text("department_id").references(() => departments.id), active: boolean("active").notNull().default(true),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  isDemo: boolean("is_demo").notNull().default(false),
});
export const sessions = pgTable("one_sessions", {
  tokenHash: text("token_hash").primaryKey(), personId: text("person_id").notNull().references(() => people.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
export const passwordResets = pgTable("one_password_resets", {
  personId: text("person_id").primaryKey().references(() => people.id),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const passwordResetLimits = pgTable("one_password_reset_limits", {
  bucketHash: text("bucket_hash").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
}, table => [index("one_password_reset_limits_window_idx").on(table.windowStartedAt)]);
// Portal-only seconds are separate from enrollment seconds. The watermark is
// shared by all tabs and enrollments of a person to prevent overlapping credit.
export const personActivity = pgTable("one_person_activity", {
  personId: text("person_id").primaryKey().references(() => people.id),
  portalSeconds: integer("portal_seconds").notNull().default(0),
  creditedThrough: timestamp("credited_through", { withTimezone: true }).notNull().defaultNow(),
});
export const trainings = pgTable("one_trainings", {
  id: text("id").primaryKey(), status: text("status").notNull().default("draft"),
  content: jsonb("content").notNull(), updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  isDemo: boolean("is_demo").notNull().default(false),
});
// Each enrollment retains the assigned content, protecting progress and grading from later edits.
export const enrollments = pgTable("one_enrollments", {
  id: text("id").primaryKey(), personId: text("person_id").notNull().references(() => people.id),
  trainingId: text("training_id").notNull().references(() => trainings.id),
  departmentId: text("department_id").references(() => departments.id), content: jsonb("content").notNull(),
  completedLessons: jsonb("completed_lessons").notNull().default([]),
  lessonProgress: jsonb("lesson_progress").notNull().default({}),
  answers: jsonb("answers"), score: integer("score"), completedAt: timestamp("completed_at", { withTimezone: true }),
  assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  dueAt: timestamp("due_at", { withTimezone: true }),
  invitationStatus: text("invitation_status").notNull().default("email_not_configured"),
  invitationSendingAt: timestamp("invitation_sending_at", { withTimezone: true }),
  quizAttempts: integer("quiz_attempts").notNull().default(0),
  quizHistory: jsonb("quiz_history").notNull().default([]),
  activeSeconds: integer("active_seconds").notNull().default(0),
  activityUpdatedAt: timestamp("activity_updated_at", { withTimezone: true }),
  isDemo: boolean("is_demo").notNull().default(false),
}, (t) => [unique().on(t.personId, t.trainingId)]);
export const deadlineReminders = pgTable("one_deadline_reminders", {
  id: text("id").primaryKey(),
  enrollmentId: text("enrollment_id").notNull().references(() => enrollments.id, { onDelete: "cascade" }),
  reminderType: text("reminder_type").notNull(),
  recipient: text("recipient").notNull(),
  status: text("status").notNull().default("pending"),
  attemptCount: integer("attempt_count").notNull().default(0),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  sendingAt: timestamp("sending_at", { withTimezone: true }),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  lastErrorCode: text("last_error_code"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("one_deadline_reminders_event_recipient_uq")
    .on(table.enrollmentId, table.reminderType, table.recipient),
  index("one_deadline_reminders_claim_idx").on(table.status, table.sendingAt),
  index("one_deadline_reminders_enrollment_idx").on(table.enrollmentId, table.reminderType),
]);
export const feedbacks = pgTable("one_feedbacks", {
  id: text("id").primaryKey(), enrollmentId: text("enrollment_id").notNull().unique().references(() => enrollments.id),
  rating: integer("rating").notNull(), comment: text("comment").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
});
export const certificates = pgTable("one_certificates", {
  id: text("id").primaryKey(), enrollmentId: text("enrollment_id").notNull().unique().references(() => enrollments.id),
  recipient: text("recipient").notNull(), training: text("training").notNull(), department: text("department").notNull(),
  duration: text("duration").notNull(), issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
});
export const uploads = pgTable("one_uploads", {
  id: text("id").primaryKey(), objectPath: text("object_path").notNull(), name: text("name").notNull(),
  contentType: text("content_type").notNull(), size: integer("size").notNull(), ready: boolean("ready").notNull().default(false),
});
export const auditLogs = pgTable("one_audit_logs", {
  id: text("id").primaryKey(), adminId: text("admin_id").notNull().references(() => people.id),
  action: text("action").notNull(), targetId: text("target_id"), createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const insertDepartmentSchema = createInsertSchema(departments);
export const insertPersonSchema = createInsertSchema(people);
export const insertTrainingSchema = createInsertSchema(trainings);
export type Person = typeof people.$inferSelect;
export type Enrollment = typeof enrollments.$inferSelect;
