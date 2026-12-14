import { table } from '../sql.js';

/** A-711 appraisal cycles and A-712 staff development programmes. */
export const up = [
  table('appraisal_cycles', `code VARCHAR(30) NOT NULL UNIQUE, name VARCHAR(140) NOT NULL,
    year SMALLINT UNSIGNED NOT NULL, starts_on DATE NOT NULL, ends_on DATE NOT NULL,
    status ENUM('draft','open','closed') NOT NULL DEFAULT 'draft', version INT UNSIGNED NOT NULL DEFAULT 1`),
  table('appraisals', `cycle_id BIGINT UNSIGNED NOT NULL, employee_id BIGINT UNSIGNED NOT NULL,
    reviewer_employee_id BIGINT UNSIGNED NOT NULL, scores JSON NOT NULL, total_rating DECIMAL(5,2) NULL,
    comments TEXT NULL, outcome VARCHAR(500) NULL,
    status ENUM('draft','submitted','approved') NOT NULL DEFAULT 'draft', version INT UNSIGNED NOT NULL DEFAULT 1,
    UNIQUE KEY uq_appraisal_cycle_employee(cycle_id,employee_id),
    CONSTRAINT fk_appraisal_cycle FOREIGN KEY(cycle_id) REFERENCES appraisal_cycles(id),
    CONSTRAINT fk_appraisal_employee FOREIGN KEY(employee_id) REFERENCES employees(id),
    CONSTRAINT fk_appraisal_reviewer FOREIGN KEY(reviewer_employee_id) REFERENCES employees(id)`),
  table('training_programs', `code VARCHAR(30) NOT NULL UNIQUE, name VARCHAR(160) NOT NULL,
    provider VARCHAR(160) NULL, description TEXT NULL, starts_on DATE NOT NULL, ends_on DATE NOT NULL,
    capacity SMALLINT UNSIGNED NOT NULL DEFAULT 30, budget DECIMAL(12,2) NOT NULL DEFAULT 0,
    status ENUM('draft','open','completed','cancelled') NOT NULL DEFAULT 'draft'`),
  table('training_nominations', `program_id BIGINT UNSIGNED NOT NULL, employee_id BIGINT UNSIGNED NOT NULL,
    nominated_by BIGINT UNSIGNED NOT NULL, status ENUM('nominated','approved','rejected','completed') NOT NULL DEFAULT 'nominated',
    note VARCHAR(1000) NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
    UNIQUE KEY uq_training_program_employee(program_id,employee_id),
    CONSTRAINT fk_training_nomination_program FOREIGN KEY(program_id) REFERENCES training_programs(id),
    CONSTRAINT fk_training_nomination_employee FOREIGN KEY(employee_id) REFERENCES employees(id),
    CONSTRAINT fk_training_nomination_user FOREIGN KEY(nominated_by) REFERENCES users(id)`),
];

export const down = ['DROP TABLE training_nominations','DROP TABLE training_programs','DROP TABLE appraisals','DROP TABLE appraisal_cycles'];
