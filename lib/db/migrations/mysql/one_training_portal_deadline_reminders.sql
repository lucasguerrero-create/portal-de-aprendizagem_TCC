-- Persisted delivery state for training deadline reminder emails.
-- Apply explicitly after validating this schema in the intended MySQL database.
-- Never run automatically during application startup.
CREATE TABLE `one_deadline_reminders` (
  `id` VARCHAR(255) NOT NULL,
  `enrollment_id` VARCHAR(255) NOT NULL,
  `reminder_type` VARCHAR(32) NOT NULL,
  `recipient` VARCHAR(254) NOT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'pending',
  `attempt_count` INT NOT NULL DEFAULT 0,
  `last_attempt_at` DATETIME(6) NULL,
  `sending_at` DATETIME(6) NULL,
  `sent_at` DATETIME(6) NULL,
  `last_error_code` VARCHAR(64) NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `one_deadline_reminders_event_recipient_uq` (`enrollment_id`, `reminder_type`, `recipient`),
  KEY `one_deadline_reminders_claim_idx` (`status`, `sending_at`),
  KEY `one_deadline_reminders_enrollment_idx` (`enrollment_id`, `reminder_type`),
  CONSTRAINT `fk_one_deadline_reminders_enrollment`
    FOREIGN KEY (`enrollment_id`) REFERENCES `one_enrollments` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
