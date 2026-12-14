import { table } from '../sql.js';

/** M05 Academic Operations (calendar part) — docs/02-DATA_MODEL.md */
export const up = [
  table('academic_years', `code VARCHAR(20) NOT NULL UNIQUE,
    starts_on DATE NOT NULL,
    ends_on DATE NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'planned'`),
  table('terms', `academic_year_id BIGINT UNSIGNED NOT NULL,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(80) NOT NULL,
    term_type VARCHAR(20) NOT NULL,
    starts_on DATE NOT NULL,
    ends_on DATE NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'planned',
    version INT UNSIGNED NOT NULL DEFAULT 1,
    CONSTRAINT fk_terms_year FOREIGN KEY (academic_year_id) REFERENCES academic_years(id)`),
  table('calendar_events', `term_id BIGINT UNSIGNED NULL,
    title VARCHAR(190) NOT NULL,
    category VARCHAR(30) NOT NULL,
    starts_on DATE NOT NULL,
    ends_on DATE NULL,
    is_public TINYINT(1) NOT NULL DEFAULT 1,
    description VARCHAR(500) NULL,
    INDEX idx_calendar_dates (starts_on),
    CONSTRAINT fk_calendar_term FOREIGN KEY (term_id) REFERENCES terms(id)`),
];
