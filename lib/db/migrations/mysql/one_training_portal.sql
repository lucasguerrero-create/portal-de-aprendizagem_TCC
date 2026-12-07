-- MySQL portal schema template. Never executed automatically.
-- Contains CREATE TABLE statements only; no database selection or row data.
-- Matched read-only against SHOW CREATE TABLE for all 13 staging tables on
-- MySQL 8.0.31-google. Still requires separate production recovery evidence,
-- current inventory, ownership review, and DBA approval before use in GCP.
-- Do not create the database one_training_portal. Production's requested
-- destination is lms_ensinamentos; this template is not approved for it yet.
-- Initialize the two technical lock rows separately with
-- one_training_portal_init.sql after validating all 13 tables.

-- Infrastructure only: row locks are held by the transaction, not a session
-- GET_LOCK that could escape through the connection pool.
CREATE TABLE `one_portal_locks` (
  `name` VARCHAR(64) NOT NULL PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_departments` (
  `id` VARCHAR(255) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `active` TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_people` (
  `id` VARCHAR(255) NOT NULL,
  `name` LONGTEXT NOT NULL,
  `email` VARCHAR(254) NOT NULL,
  `password_hash` LONGTEXT NOT NULL,
  `role` LONGTEXT NOT NULL,
  `department_id` VARCHAR(255) NULL,
  `active` TINYINT(1) NOT NULL DEFAULT 1,
  `must_change_password` TINYINT(1) NOT NULL DEFAULT 0,
  `is_demo` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `one_people_email_uq` (`email`),
  KEY `fk_one_people_department` (`department_id`),
  CONSTRAINT `fk_one_people_department`
    FOREIGN KEY (`department_id`) REFERENCES `one_departments` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_sessions` (
  `token_hash` VARCHAR(255) NOT NULL,
  `person_id` VARCHAR(255) NOT NULL,
  `expires_at` DATETIME(6) NOT NULL,
  PRIMARY KEY (`token_hash`),
  KEY `fk_one_sessions_person` (`person_id`),
  CONSTRAINT `fk_one_sessions_person`
    FOREIGN KEY (`person_id`) REFERENCES `one_people` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_password_resets` (
  `person_id` VARCHAR(255) NOT NULL,
  `code_hash` VARCHAR(255) NOT NULL,
  `expires_at` DATETIME(6) NOT NULL,
  `attempts` INT NOT NULL DEFAULT 0,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`person_id`),
  UNIQUE KEY `one_password_resets_code_hash_uq` (`code_hash`),
  CONSTRAINT `fk_one_password_resets_person`
    FOREIGN KEY (`person_id`) REFERENCES `one_people` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_password_reset_limits` (
  `bucket_hash` VARCHAR(255) NOT NULL,
  `count` INT NOT NULL DEFAULT 0,
  `window_started_at` DATETIME(6) NOT NULL,
  PRIMARY KEY (`bucket_hash`),
  KEY `one_password_reset_limits_window_idx` (`window_started_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_person_activity` (
  `person_id` VARCHAR(255) NOT NULL,
  `portal_seconds` INT NOT NULL DEFAULT 0,
  `credited_through` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`person_id`),
  CONSTRAINT `fk_one_person_activity_person`
    FOREIGN KEY (`person_id`) REFERENCES `one_people` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_trainings` (
  `id` VARCHAR(255) NOT NULL,
  `status` LONGTEXT NOT NULL DEFAULT ('draft'),
  `content` JSON NOT NULL,
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `is_demo` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_enrollments` (
  `id` VARCHAR(255) NOT NULL,
  `person_id` VARCHAR(255) NOT NULL,
  `training_id` VARCHAR(255) NOT NULL,
  `department_id` VARCHAR(255) NULL,
  `content` JSON NOT NULL,
  `completed_lessons` JSON NOT NULL DEFAULT (JSON_ARRAY()),
  `lesson_progress` JSON NOT NULL DEFAULT (JSON_OBJECT()),
  `answers` JSON NULL,
  `score` INT NULL,
  `completed_at` DATETIME(6) NULL,
  `assigned_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `due_at` DATETIME(6) NULL,
  `invitation_status` LONGTEXT NOT NULL DEFAULT ('email_not_configured'),
  `invitation_sending_at` DATETIME(6) NULL,
  `quiz_attempts` INT NOT NULL DEFAULT 0,
  `quiz_history` JSON NOT NULL DEFAULT (JSON_ARRAY()),
  `active_seconds` INT NOT NULL DEFAULT 0,
  `activity_updated_at` DATETIME(6) NULL,
  `is_demo` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `one_enrollments_person_training_uq` (`person_id`, `training_id`),
  KEY `fk_one_enrollments_training` (`training_id`),
  KEY `fk_one_enrollments_department` (`department_id`),
  CONSTRAINT `fk_one_enrollments_department`
    FOREIGN KEY (`department_id`) REFERENCES `one_departments` (`id`),
  CONSTRAINT `fk_one_enrollments_person`
    FOREIGN KEY (`person_id`) REFERENCES `one_people` (`id`),
  CONSTRAINT `fk_one_enrollments_training`
    FOREIGN KEY (`training_id`) REFERENCES `one_trainings` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_feedbacks` (
  `id` VARCHAR(255) NOT NULL,
  `enrollment_id` VARCHAR(255) NOT NULL,
  `rating` INT NOT NULL,
  `comment` LONGTEXT NOT NULL,
  `sent_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `one_feedbacks_enrollment_uq` (`enrollment_id`),
  CONSTRAINT `fk_one_feedbacks_enrollment`
    FOREIGN KEY (`enrollment_id`) REFERENCES `one_enrollments` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_certificates` (
  `id` VARCHAR(255) NOT NULL,
  `enrollment_id` VARCHAR(255) NOT NULL,
  `recipient` LONGTEXT NOT NULL,
  `training` LONGTEXT NOT NULL,
  `department` LONGTEXT NOT NULL,
  `duration` LONGTEXT NOT NULL,
  `issued_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `one_certificates_enrollment_uq` (`enrollment_id`),
  CONSTRAINT `fk_one_certificates_enrollment`
    FOREIGN KEY (`enrollment_id`) REFERENCES `one_enrollments` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_uploads` (
  `id` VARCHAR(255) NOT NULL,
  `object_path` LONGTEXT NOT NULL,
  `name` LONGTEXT NOT NULL,
  `content_type` LONGTEXT NOT NULL,
  `size` INT NOT NULL,
  `ready` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE `one_audit_logs` (
  `id` VARCHAR(255) NOT NULL,
  `admin_id` VARCHAR(255) NOT NULL,
  `action` LONGTEXT NOT NULL,
  `target_id` LONGTEXT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  KEY `fk_one_audit_logs_admin` (`admin_id`),
  CONSTRAINT `fk_one_audit_logs_admin`
    FOREIGN KEY (`admin_id`) REFERENCES `one_people` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
