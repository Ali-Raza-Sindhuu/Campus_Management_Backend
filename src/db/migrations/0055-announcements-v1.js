/** Announcements v4.1 — docs/13 §13.1 rules AN1–AN6. */
export const up = [
  `CREATE TABLE announcements (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, title VARCHAR(160) NOT NULL, body TEXT NOT NULL, important TINYINT(1) NOT NULL DEFAULT 0,
    audience VARCHAR(20) NOT NULL DEFAULT 'everyone', department_id BIGINT UNSIGNED NULL, program_id BIGINT UNSIGNED NULL, batch_id BIGINT UNSIGNED NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'draft', publish_at DATETIME(3) NULL, expires_at DATETIME(3) NULL, corrected_at DATETIME(3) NULL, withdrawn_reason VARCHAR(300) NULL,
    created_by BIGINT UNSIGNED NOT NULL, published_by BIGINT UNSIGNED NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_announcements_live (status, publish_at, expires_at),
    CONSTRAINT fk_announcements_department FOREIGN KEY (department_id) REFERENCES departments (id), CONSTRAINT fk_announcements_program FOREIGN KEY (program_id) REFERENCES programs (id), CONSTRAINT fk_announcements_batch FOREIGN KEY (batch_id) REFERENCES batches (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE announcement_reads (
    announcement_id BIGINT UNSIGNED NOT NULL, user_id BIGINT UNSIGNED NOT NULL, read_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY (announcement_id, user_id), KEY idx_announcement_reads_user (user_id),
    CONSTRAINT fk_announcement_reads_item FOREIGN KEY (announcement_id) REFERENCES announcements (id) ON DELETE CASCADE, CONSTRAINT fk_announcement_reads_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
export const down = ['DROP TABLE announcement_reads', 'DROP TABLE announcements'];
