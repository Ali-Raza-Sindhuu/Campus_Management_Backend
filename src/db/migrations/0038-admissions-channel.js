/**
 * Admission channel — docs/02 §admissions, docs/01 §admission flow.
 * Applications arrive ONLINE (applicant portal) or as a WALK-IN at the admissions office, where staff enter
 * the form on the applicant's behalf. `recorded_by` is the staff user who entered a walk-in application.
 */
export const up = [
  `ALTER TABLE admission_applications
    ADD COLUMN channel VARCHAR(20) NOT NULL DEFAULT 'online' AFTER cycle_id,
    ADD COLUMN recorded_by BIGINT UNSIGNED NULL AFTER channel,
    ADD INDEX idx_admission_app_channel (channel),
    ADD CONSTRAINT fk_app_recorded_by FOREIGN KEY (recorded_by) REFERENCES users(id)`,
];

export const down = [
  'ALTER TABLE admission_applications DROP FOREIGN KEY fk_app_recorded_by, DROP INDEX idx_admission_app_channel, DROP COLUMN recorded_by, DROP COLUMN channel',
];
