-- Technical runtime state only; no learner, admin, demo, or business records.
-- Run once after the structure is created and validated, while this table is empty.
-- Do not use INSERT IGNORE or rerun after a partial/unknown initialization.
INSERT INTO `one_portal_locks` (`name`)
VALUES ('bootstrap'), ('password-reset-limits');
