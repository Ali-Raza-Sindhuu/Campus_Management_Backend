/**
 * Teacher portal v3.5 — docs/14 §Teacher rules TR1–TR10.
 * Attendance submission time (48-hour correction window), review of student leave, the advisor's recommendation on
 * course changes, and posts (materials and notices) that a teacher shares with a section.
 */
export const up = [
  'ALTER TABLE attendance_sessions ADD COLUMN submitted_at DATETIME NULL AFTER status',
  "UPDATE attendance_sessions SET submitted_at = updated_at WHERE status IN ('submitted','locked')",
  `ALTER TABLE attendance_leave_requests
    ADD COLUMN reviewed_by BIGINT UNSIGNED NULL AFTER status,
    ADD COLUMN reviewed_at DATETIME NULL AFTER reviewed_by,
    ADD COLUMN review_note VARCHAR(500) NULL AFTER reviewed_at,
    ADD CONSTRAINT fk_attendance_leave_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id)`,
  `ALTER TABLE add_drop_requests
    ADD COLUMN advisor_note VARCHAR(500) NULL AFTER advisor_status,
    ADD COLUMN advisor_user_id BIGINT UNSIGNED NULL AFTER advisor_note,
    ADD COLUMN advisor_at DATETIME NULL AFTER advisor_user_id,
    ADD CONSTRAINT fk_add_drop_advisor FOREIGN KEY (advisor_user_id) REFERENCES users(id)`,
  `CREATE TABLE section_posts (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    class_section_id BIGINT UNSIGNED NOT NULL,
    kind ENUM('notice','material') NOT NULL,
    title VARCHAR(160) NOT NULL,
    body VARCHAR(4000) NULL,
    link_url VARCHAR(500) NULL,
    is_pinned TINYINT(1) NOT NULL DEFAULT 0,
    posted_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY ix_section_posts_section (class_section_id, created_at),
    CONSTRAINT fk_section_posts_section FOREIGN KEY (class_section_id) REFERENCES class_sections(id) ON DELETE CASCADE,
    CONSTRAINT fk_section_posts_user FOREIGN KEY (posted_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

export const down = [
  'DROP TABLE section_posts',
  'ALTER TABLE add_drop_requests DROP FOREIGN KEY fk_add_drop_advisor',
  'ALTER TABLE add_drop_requests DROP COLUMN advisor_note, DROP COLUMN advisor_user_id, DROP COLUMN advisor_at',
  'ALTER TABLE attendance_leave_requests DROP FOREIGN KEY fk_attendance_leave_reviewer',
  'ALTER TABLE attendance_leave_requests DROP COLUMN reviewed_by, DROP COLUMN reviewed_at, DROP COLUMN review_note',
  'ALTER TABLE attendance_sessions DROP COLUMN submitted_at',
];
