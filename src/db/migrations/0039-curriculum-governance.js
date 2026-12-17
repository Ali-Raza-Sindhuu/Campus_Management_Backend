/**
 * Curriculum governance — docs/02 M04, docs/13 §4.1 (rules C1–C14).
 * Maker–checker: who submitted a scheme (the approver must be someone else), the note a reviewer leaves when
 * returning it to draft, and which version a scheme was cloned from (for "compare with previous version").
 */
export const up = [
  `ALTER TABLE curricula
    ADD COLUMN submitted_by BIGINT UNSIGNED NULL AFTER version,
    ADD COLUMN submitted_at DATETIME(3) NULL AFTER submitted_by,
    ADD COLUMN review_note VARCHAR(500) NULL AFTER approved_at,
    ADD COLUMN cloned_from_id BIGINT UNSIGNED NULL AFTER review_note,
    ADD CONSTRAINT fk_curricula_submitted_by FOREIGN KEY (submitted_by) REFERENCES users(id),
    ADD CONSTRAINT fk_curricula_cloned_from FOREIGN KEY (cloned_from_id) REFERENCES curricula(id)`,
];

export const down = [
  `ALTER TABLE curricula DROP FOREIGN KEY fk_curricula_cloned_from, DROP FOREIGN KEY fk_curricula_submitted_by,
    DROP COLUMN cloned_from_id, DROP COLUMN review_note, DROP COLUMN submitted_at, DROP COLUMN submitted_by`,
];
