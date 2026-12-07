-- One-time login email verification codes.
-- Apply only after validating this migration in one_training_portal_staging.
-- Never run automatically on application startup.
CREATE TABLE `one_login_verifications` (
  `person_id` VARCHAR(255) NOT NULL,
  `code_hash` VARCHAR(255) NOT NULL,
  `expires_at` DATETIME(6) NOT NULL,
  `attempts` INT NOT NULL DEFAULT 0,
  `request_count` INT NOT NULL DEFAULT 0,
  `window_started_at` DATETIME(6) NOT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`person_id`),
  CONSTRAINT `fk_one_login_verifications_person`
    FOREIGN KEY (`person_id`) REFERENCES `one_people` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;
