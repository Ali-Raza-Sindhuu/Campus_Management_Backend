import { table } from '../sql.js';

/** A-707 employee contracts and renewal/expiry tracking. */
export const up = [
  table('contracts', `employee_id BIGINT UNSIGNED NOT NULL, contract_type ENUM('permanent','fixed_term','visiting','daily_wage') NOT NULL,
    starts_on DATE NOT NULL, ends_on DATE NULL, salary_package_id BIGINT UNSIGNED NULL, file_id BIGINT UNSIGNED NULL,
    status ENUM('draft','active','expired','terminated') NOT NULL DEFAULT 'draft', version INT UNSIGNED NOT NULL DEFAULT 1,
    INDEX idx_contract_expiry (status,ends_on),
    CONSTRAINT fk_contract_employee FOREIGN KEY(employee_id) REFERENCES employees(id),
    CONSTRAINT fk_contract_file FOREIGN KEY(file_id) REFERENCES files(id)`),
];

export const down = ['DROP TABLE contracts'];
