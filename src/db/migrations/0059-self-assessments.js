/** The employee's own words before the appraisal — docs/13 §11.0 HR18. */
export const up = [
  `CREATE TABLE appraisal_self_assessments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, cycle_id BIGINT UNSIGNED NOT NULL, employee_id BIGINT UNSIGNED NOT NULL, achievements TEXT NOT NULL, plans TEXT NOT NULL, support_needed TEXT NULL, submitted_at DATETIME(3) NOT NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_self_assessment (cycle_id, employee_id),
    CONSTRAINT fk_self_assessment_cycle FOREIGN KEY (cycle_id) REFERENCES appraisal_cycles (id), CONSTRAINT fk_self_assessment_employee FOREIGN KEY (employee_id) REFERENCES employees (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
export const down = ['DROP TABLE appraisal_self_assessments'];
