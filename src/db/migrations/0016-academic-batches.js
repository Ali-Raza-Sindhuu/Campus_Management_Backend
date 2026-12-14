import { table } from '../sql.js';

/** A-223 intake batches and their administrative sections. */
export const up = [
  table('batches', `program_id BIGINT UNSIGNED NOT NULL,
    curriculum_id BIGINT UNSIGNED NOT NULL,
    intake_term_id BIGINT UNSIGNED NOT NULL,
    code VARCHAR(30) NOT NULL UNIQUE,
    name VARCHAR(120) NOT NULL,
    expected_graduation_term_id BIGINT UNSIGNED NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'active',
    version INT UNSIGNED NOT NULL DEFAULT 1,
    INDEX idx_batches_program (program_id, status),
    CONSTRAINT fk_batches_program FOREIGN KEY (program_id) REFERENCES programs(id),
    CONSTRAINT fk_batches_curriculum FOREIGN KEY (curriculum_id) REFERENCES curricula(id),
    CONSTRAINT fk_batches_intake_term FOREIGN KEY (intake_term_id) REFERENCES terms(id),
    CONSTRAINT fk_batches_graduation_term FOREIGN KEY (expected_graduation_term_id) REFERENCES terms(id)`),
  table('batch_sections', `batch_id BIGINT UNSIGNED NOT NULL,
    code VARCHAR(10) NOT NULL,
    capacity SMALLINT UNSIGNED NOT NULL DEFAULT 40,
    advisor_employee_id BIGINT UNSIGNED NULL,
    shift VARCHAR(20) NULL,
    UNIQUE KEY uq_batch_section (batch_id, code),
    CONSTRAINT fk_batch_sections_batch FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE`),
];
