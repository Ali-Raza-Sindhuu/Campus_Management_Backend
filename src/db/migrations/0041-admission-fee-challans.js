import { table } from '../sql.js';

/**
 * Admission fee challans — docs/13 §7.0 rules AD4, AD5, AD11 and docs/02 §M06.
 * A stand-in for Finance invoices (payer_type 'applicant') until the Finance module is signed off:
 * `processing` challans are generated on submission, `admission` challans when an offer is issued.
 */
export const up = [
  'ALTER TABLE admission_cycles ADD COLUMN admission_fee DECIMAL(14,2) NOT NULL DEFAULT 0 AFTER application_fee',
  table('admission_fee_challans', `challan_no VARCHAR(30) NOT NULL UNIQUE,
    application_id BIGINT UNSIGNED NOT NULL,
    offer_id BIGINT UNSIGNED NULL,
    kind VARCHAR(20) NOT NULL,
    amount DECIMAL(14,2) NOT NULL,
    due_on DATE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'unpaid',
    paid_on DATE NULL,
    paid_via VARCHAR(80) NULL,
    payment_reference VARCHAR(80) NULL,
    recorded_by BIGINT UNSIGNED NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    INDEX idx_afc_application (application_id, kind),
    CONSTRAINT fk_afc_application FOREIGN KEY (application_id) REFERENCES admission_applications(id) ON DELETE CASCADE,
    CONSTRAINT fk_afc_offer FOREIGN KEY (offer_id) REFERENCES admission_offers(id),
    CONSTRAINT fk_afc_recorder FOREIGN KEY (recorded_by) REFERENCES users(id)`),
];

export const down = ['DROP TABLE admission_fee_challans', 'ALTER TABLE admission_cycles DROP COLUMN admission_fee'];
