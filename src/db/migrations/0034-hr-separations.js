import { table } from '../sql.js';

/** A-713 separation requests, impact clearances and completion gate. */
export const up = [
  table('separations', `employee_id BIGINT UNSIGNED NOT NULL, separation_type ENUM('resigned','terminated','retired') NOT NULL,
    requested_on DATE NOT NULL, last_working_day DATE NOT NULL, reason VARCHAR(2000) NOT NULL,
    status ENUM('requested','approved','clearing','cleared','completed','rejected') NOT NULL DEFAULT 'requested',
    initiated_by BIGINT UNSIGNED NOT NULL, approved_by BIGINT UNSIGNED NULL, approved_at DATETIME(3) NULL,
    completed_at DATETIME(3) NULL, settlement_amount DECIMAL(12,2) NULL, version INT UNSIGNED NOT NULL DEFAULT 1,
    INDEX idx_separation_employee_status(employee_id,status),
    CONSTRAINT fk_separation_employee FOREIGN KEY(employee_id) REFERENCES employees(id),
    CONSTRAINT fk_separation_initiator FOREIGN KEY(initiated_by) REFERENCES users(id),
    CONSTRAINT fk_separation_approver FOREIGN KEY(approved_by) REFERENCES users(id)`),
  table('separation_clearances', `separation_id BIGINT UNSIGNED NOT NULL, office_code VARCHAR(30) NOT NULL,
    office_name VARCHAR(100) NOT NULL, status ENUM('pending','cleared','blocked') NOT NULL DEFAULT 'pending',
    cleared_by BIGINT UNSIGNED NULL, cleared_at DATETIME(3) NULL, note VARCHAR(1000) NULL,
    version INT UNSIGNED NOT NULL DEFAULT 1, UNIQUE KEY uq_separation_clearance(separation_id,office_code),
    CONSTRAINT fk_separation_clearance_request FOREIGN KEY(separation_id) REFERENCES separations(id) ON DELETE CASCADE,
    CONSTRAINT fk_separation_clearance_user FOREIGN KEY(cleared_by) REFERENCES users(id)`),
];

export const down = ['DROP TABLE separation_clearances','DROP TABLE separations'];
