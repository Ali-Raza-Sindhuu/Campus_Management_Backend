import { table } from '../sql.js';

/**
 * Students v3.2 — docs/13 §8.0 (rules ST1–ST18), docs/02 M07.
 * Imported / manual students (no admission application), encrypted CNIC, academic standing kept apart from status,
 * per-term activation (`student_terms`), standing history, discipline decisions with penalties, ID card reissue,
 * and the shared `academic.regulations` setting used by Students, Registration and Exams.
 */
const regulations = {
  probationCgpa: 2.0, dismissAfterProbations: 2, deansListSgpa: 3.5, deansListMinCredits: 15,
  maxFrozenTerms: 2, maxExtraSemesters: 6, idCardReissueFee: 500,
  creditLoad: { min: 12, normalMax: 18, overloadMax: 21, overloadMinCgpa: 3.5 },
  attendanceMinPercent: 75, attendanceCondonePercent: 5,
  repeatGrades: ['F', 'D', 'D+', 'C-'], maxRepeatsPerCourse: 2, repeatPolicy: 'best',
};

export const up = [
  `ALTER TABLE students
    MODIFY COLUMN application_id BIGINT UNSIGNED NULL,
    ADD COLUMN admission_source VARCHAR(20) NOT NULL DEFAULT 'admissions' AFTER application_id,
    ADD COLUMN cnic_ciphertext VARCHAR(255) NULL AFTER father_name,
    ADD COLUMN cnic_hash CHAR(64) NULL AFTER cnic_ciphertext,
    ADD COLUMN cnic_masked VARCHAR(20) NULL AFTER cnic_hash,
    ADD COLUMN academic_standing VARCHAR(30) NOT NULL DEFAULT 'good' AFTER status,
    ADD COLUMN legacy_summary JSON NULL AFTER earned_credits,
    ADD UNIQUE KEY uq_students_cnic_hash (cnic_hash),
    ADD INDEX idx_students_standing (academic_standing)`,
  table('student_terms', `student_id BIGINT UNSIGNED NOT NULL,
    term_id BIGINT UNSIGNED NOT NULL,
    semester_no TINYINT UNSIGNED NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'activated',
    activated_by BIGINT UNSIGNED NULL,
    note VARCHAR(500) NULL,
    UNIQUE KEY uq_student_term (student_id, term_id),
    INDEX idx_student_terms_term (term_id, status),
    CONSTRAINT fk_student_terms_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
    CONSTRAINT fk_student_terms_term FOREIGN KEY (term_id) REFERENCES terms(id),
    CONSTRAINT fk_student_terms_user FOREIGN KEY (activated_by) REFERENCES users(id)`),
  table('academic_standing_history', `student_id BIGINT UNSIGNED NOT NULL,
    term_id BIGINT UNSIGNED NULL,
    sgpa DECIMAL(4,2) NULL,
    cgpa DECIMAL(4,2) NULL,
    standing VARCHAR(30) NOT NULL,
    source VARCHAR(20) NOT NULL DEFAULT 'results',
    note VARCHAR(1000) NULL,
    decided_by BIGINT UNSIGNED NULL,
    INDEX idx_standing_student (student_id, id),
    CONSTRAINT fk_standing_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
    CONSTRAINT fk_standing_term FOREIGN KEY (term_id) REFERENCES terms(id),
    CONSTRAINT fk_standing_user FOREIGN KEY (decided_by) REFERENCES users(id)`),
  `ALTER TABLE student_status_requests
    ADD COLUMN term_id BIGINT UNSIGNED NULL AFTER request_type,
    ADD COLUMN review_note VARCHAR(1000) NULL AFTER reviewed_at,
    ADD CONSTRAINT fk_ssr_term FOREIGN KEY (term_id) REFERENCES terms(id)`,
  `ALTER TABLE student_program_transfers
    ADD COLUMN to_batch_id BIGINT UNSIGNED NULL AFTER to_program_id,
    ADD COLUMN review_note VARCHAR(1000) NULL AFTER reviewed_at,
    ADD CONSTRAINT fk_spt_to_batch FOREIGN KEY (to_batch_id) REFERENCES batches(id)`,
  `ALTER TABLE disciplinary_cases
    ADD COLUMN opened_by BIGINT UNSIGNED NULL AFTER status,
    ADD COLUMN decided_by BIGINT UNSIGNED NULL AFTER opened_by,
    ADD COLUMN decided_on DATE NULL AFTER decided_by,
    ADD COLUMN penalty_type VARCHAR(20) NULL AFTER penalty,
    ADD COLUMN fine_amount DECIMAL(14,2) NULL AFTER penalty_type,
    ADD COLUMN suspension_until DATE NULL AFTER fine_amount,
    ADD COLUMN fine_id BIGINT UNSIGNED NULL AFTER suspension_until,
    ADD COLUMN hold_id BIGINT UNSIGNED NULL AFTER fine_id,
    ADD CONSTRAINT fk_dc_opened_by FOREIGN KEY (opened_by) REFERENCES users(id),
    ADD CONSTRAINT fk_dc_decided_by FOREIGN KEY (decided_by) REFERENCES users(id)`,
  `ALTER TABLE id_cards
    ADD COLUMN issued_by BIGINT UNSIGNED NULL AFTER reprint_reason,
    ADD COLUMN fine_id BIGINT UNSIGNED NULL AFTER issued_by`,
  `ALTER TABLE clearance_requests ADD COLUMN completed_at DATETIME(3) NULL AFTER status`,
  "UPDATE students SET status = 'active' WHERE status = 'probation'",
  // Every student enrolled through Admissions is activated for their intake term as semester 1.
  `INSERT IGNORE INTO student_terms (student_id, term_id, semester_no, status, note)
    SELECT id, admission_term_id, 1, 'activated', 'Activated at enrolment' FROM students`,
  `INSERT IGNORE INTO settings (\`key\`, value, module, description) VALUES ('academic.regulations', '${JSON.stringify(regulations)}', 'academic',
    'Probation, freeze, maximum duration, credit load, attendance and repeat rules (docs/13 §6.0, §8.0, §9.0)')`,
];

export const down = [
  "DELETE FROM settings WHERE `key` = 'academic.regulations'",
  'ALTER TABLE clearance_requests DROP COLUMN completed_at',
  'ALTER TABLE id_cards DROP COLUMN fine_id, DROP COLUMN issued_by',
  'ALTER TABLE disciplinary_cases DROP FOREIGN KEY fk_dc_decided_by, DROP FOREIGN KEY fk_dc_opened_by, DROP COLUMN hold_id, DROP COLUMN fine_id, DROP COLUMN suspension_until, DROP COLUMN fine_amount, DROP COLUMN penalty_type, DROP COLUMN decided_on, DROP COLUMN decided_by, DROP COLUMN opened_by',
  'ALTER TABLE student_program_transfers DROP FOREIGN KEY fk_spt_to_batch, DROP COLUMN review_note, DROP COLUMN to_batch_id',
  'ALTER TABLE student_status_requests DROP FOREIGN KEY fk_ssr_term, DROP COLUMN review_note, DROP COLUMN term_id',
  'DROP TABLE academic_standing_history',
  'DROP TABLE student_terms',
  'ALTER TABLE students DROP INDEX idx_students_standing, DROP INDEX uq_students_cnic_hash, DROP COLUMN legacy_summary, DROP COLUMN academic_standing, DROP COLUMN cnic_masked, DROP COLUMN cnic_hash, DROP COLUMN cnic_ciphertext, DROP COLUMN admission_source',
];
