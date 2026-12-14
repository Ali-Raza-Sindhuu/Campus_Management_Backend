/** Durable Admissions → SIS handoff keyed to the confirmed offer (docs/01 §4, docs/02 §M06). */
export const up = [
  `CREATE TABLE admission_enrollment_handoffs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    application_id BIGINT UNSIGNED NOT NULL UNIQUE,
    applicant_account_id BIGINT UNSIGNED NOT NULL,
    program_id BIGINT UNSIGNED NOT NULL,
    admission_term_id BIGINT UNSIGNED NOT NULL,
    batch_id BIGINT UNSIGNED NULL,
    full_name VARCHAR(150) NOT NULL,
    father_name VARCHAR(150) NULL,
    personal_snapshot JSON NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    provisioned_student_id BIGINT UNSIGNED NULL,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    CONSTRAINT fk_aeh_application FOREIGN KEY (application_id) REFERENCES admission_applications(id),
    CONSTRAINT fk_aeh_account FOREIGN KEY (applicant_account_id) REFERENCES applicant_accounts(id),
    CONSTRAINT fk_aeh_program FOREIGN KEY (program_id) REFERENCES programs(id),
    CONSTRAINT fk_aeh_term FOREIGN KEY (admission_term_id) REFERENCES terms(id),
    CONSTRAINT fk_aeh_batch FOREIGN KEY (batch_id) REFERENCES batches(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
export const down = ['DROP TABLE admission_enrollment_handoffs'];
