/** Library circulation v3.9 — docs/13 §12.1 rules LB1–LB8. */
export const up = [
  'ALTER TABLE library_items ADD COLUMN price DECIMAL(10,2) NULL AFTER language',
  `CREATE TABLE library_loans (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, copy_id BIGINT UNSIGNED NOT NULL, student_id BIGINT UNSIGNED NULL, employee_id BIGINT UNSIGNED NULL,
    issued_on DATE NOT NULL, due_on DATE NOT NULL, returned_on DATE NULL, renew_count TINYINT UNSIGNED NOT NULL DEFAULT 0, outcome VARCHAR(20) NULL, note VARCHAR(300) NULL, fine_id BIGINT UNSIGNED NULL,
    issued_by BIGINT UNSIGNED NOT NULL, received_by BIGINT UNSIGNED NULL,
    open_copy_id BIGINT UNSIGNED AS (IF(returned_on IS NULL, copy_id, NULL)) STORED,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_loan_open (open_copy_id), KEY idx_loans_student (student_id, returned_on), KEY idx_loans_employee (employee_id, returned_on), KEY idx_loans_due (returned_on, due_on),
    CONSTRAINT fk_loans_copy FOREIGN KEY (copy_id) REFERENCES library_copies (id), CONSTRAINT fk_loans_student FOREIGN KEY (student_id) REFERENCES students (id), CONSTRAINT fk_loans_employee FOREIGN KEY (employee_id) REFERENCES employees (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE library_reservations (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, item_id BIGINT UNSIGNED NOT NULL, student_id BIGINT UNSIGNED NULL, employee_id BIGINT UNSIGNED NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'waiting', copy_id BIGINT UNSIGNED NULL, ready_until DATE NULL, closed_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_reservations_item (item_id, status, id), KEY idx_reservations_student (student_id, status), KEY idx_reservations_employee (employee_id, status),
    CONSTRAINT fk_reservations_item FOREIGN KEY (item_id) REFERENCES library_items (id), CONSTRAINT fk_reservations_copy FOREIGN KEY (copy_id) REFERENCES library_copies (id), CONSTRAINT fk_reservations_student FOREIGN KEY (student_id) REFERENCES students (id), CONSTRAINT fk_reservations_employee FOREIGN KEY (employee_id) REFERENCES employees (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `INSERT IGNORE INTO settings (\`key\`, value, module, description) VALUES ('library.policies', '{"student":{"loans":4,"days":14},"employee":{"loans":10,"days":30},"renewals":2,"finePerDay":20,"blockFinesOver":500,"holdDays":3}', 'library', 'Loan limits, days and fines')`,
];
export const down = ["DELETE FROM settings WHERE `key` = 'library.policies'", 'DROP TABLE library_reservations', 'DROP TABLE library_loans', 'ALTER TABLE library_items DROP COLUMN price'];
