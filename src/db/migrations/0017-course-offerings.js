import { table } from '../sql.js';

/** A-224 term offerings generated from a batch's curriculum. */
export const up = [
  table('course_offerings', `term_id BIGINT UNSIGNED NOT NULL,
    course_id BIGINT UNSIGNED NOT NULL,
    department_id BIGINT UNSIGNED NOT NULL,
    offered_for_batch_id BIGINT UNSIGNED NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'planned',
    version INT UNSIGNED NOT NULL DEFAULT 1,
    UNIQUE KEY uq_offering_term_course_batch (term_id, course_id, offered_for_batch_id),
    INDEX idx_offerings_term_status (term_id, status),
    CONSTRAINT fk_offerings_term FOREIGN KEY (term_id) REFERENCES terms(id),
    CONSTRAINT fk_offerings_course FOREIGN KEY (course_id) REFERENCES courses(id),
    CONSTRAINT fk_offerings_department FOREIGN KEY (department_id) REFERENCES departments(id),
    CONSTRAINT fk_offerings_batch FOREIGN KEY (offered_for_batch_id) REFERENCES batches(id)`),
];
