import { table } from '../sql.js';

/** A-209 grading schemes and effective academic policy values. */
export const up = [
  table('grading_schemes', `code VARCHAR(30) NOT NULL UNIQUE,
    name VARCHAR(120) NOT NULL,
    is_default TINYINT(1) NOT NULL DEFAULT 0,
    version INT UNSIGNED NOT NULL DEFAULT 1`),
  table('grading_scheme_bands', `grading_scheme_id BIGINT UNSIGNED NOT NULL,
    letter VARCHAR(5) NOT NULL,
    min_percent DECIMAL(5,2) NOT NULL,
    max_percent DECIMAL(5,2) NOT NULL,
    grade_point DECIMAL(4,2) NOT NULL,
    is_passing TINYINT(1) NOT NULL DEFAULT 1,
    UNIQUE KEY uq_grading_band (grading_scheme_id, letter),
    CONSTRAINT fk_grading_bands_scheme FOREIGN KEY (grading_scheme_id) REFERENCES grading_schemes(id) ON DELETE CASCADE`),
  table('academic_policies', `code VARCHAR(50) NOT NULL UNIQUE,
    value JSON NOT NULL,
    effective_from DATE NOT NULL`),
];
