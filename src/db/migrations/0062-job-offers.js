import { table } from '../sql.js';

/** Private offer links for candidates (docs/13 §11.0 HR22). Only the hash of a token is stored. */
export const up = [
  table('job_offers', `candidate_application_id BIGINT UNSIGNED NOT NULL, token_hash CHAR(64) NOT NULL UNIQUE, salary DECIMAL(12,2) NOT NULL, joining_date DATE NOT NULL, reply_by DATE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open', decline_reason VARCHAR(500) NULL, decided_at DATETIME(3) NULL, created_by BIGINT UNSIGNED NULL,
    KEY idx_offer_application (candidate_application_id, id),
    CONSTRAINT fk_offer_application FOREIGN KEY (candidate_application_id) REFERENCES candidate_applications (id), CONSTRAINT fk_offer_creator FOREIGN KEY (created_by) REFERENCES users (id)`),
];
export const down = ['DROP TABLE IF EXISTS job_offers'];
