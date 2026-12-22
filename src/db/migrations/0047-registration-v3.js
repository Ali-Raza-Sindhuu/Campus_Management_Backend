/**
 * Registration v3.3 — docs/13 §6.0 (rules RG1–RG17), docs/02 M08.
 * Registrar overrides and provisional prerequisites on the enrolment, status change trail, attendance condonation,
 * withdrawal (W) requests, and the registration limits added to the shared `academic.regulations` setting.
 */
export const up = [
  `ALTER TABLE student_enrollments
    ADD COLUMN override_reason VARCHAR(500) NULL AFTER registered_at,
    ADD COLUMN override_by BIGINT UNSIGNED NULL AFTER override_reason,
    ADD COLUMN provisional_prerequisite TINYINT(1) NOT NULL DEFAULT 0 AFTER override_by,
    ADD COLUMN status_changed_at DATETIME NULL AFTER provisional_prerequisite,
    ADD COLUMN status_reason VARCHAR(500) NULL AFTER status_changed_at,
    ADD COLUMN condoned_by BIGINT UNSIGNED NULL AFTER status_reason,
    ADD COLUMN condoned_at DATETIME NULL AFTER condoned_by,
    ADD COLUMN condone_note VARCHAR(500) NULL AFTER condoned_at,
    ADD CONSTRAINT fk_enrollments_override_by FOREIGN KEY (override_by) REFERENCES users(id),
    ADD CONSTRAINT fk_enrollments_condoned_by FOREIGN KEY (condoned_by) REFERENCES users(id),
    ADD INDEX idx_enrollments_term_status (term_id, status)`,
  "ALTER TABLE add_drop_requests MODIFY action ENUM('add','drop','swap','withdraw') NOT NULL",
  // Keep any value already set; add only the missing registration limits.
  `UPDATE settings SET value = JSON_MERGE_PATCH(
      JSON_OBJECT('probationMaxCredits', 15, 'minCreditsWarning', 12, 'withdrawWeeks', 10, 'lateRegistrationFee', 1000), value)
    WHERE \`key\` = 'academic.regulations'`,
];

export const down = [
  `ALTER TABLE student_enrollments DROP FOREIGN KEY fk_enrollments_override_by, DROP FOREIGN KEY fk_enrollments_condoned_by, DROP INDEX idx_enrollments_term_status,
    DROP COLUMN override_reason, DROP COLUMN override_by, DROP COLUMN provisional_prerequisite, DROP COLUMN status_changed_at,
    DROP COLUMN status_reason, DROP COLUMN condoned_by, DROP COLUMN condoned_at, DROP COLUMN condone_note`,
  "UPDATE add_drop_requests SET action = 'drop' WHERE action = 'withdraw'",
  "ALTER TABLE add_drop_requests MODIFY action ENUM('add','drop','swap') NOT NULL",
];
