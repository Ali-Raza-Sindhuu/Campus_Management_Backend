import { table } from '../sql.js';

/** Term billing, fine invoicing, budgets and procure-to-pay workflows. */
export const up = [
  table('budgets', `fiscal_year_id BIGINT UNSIGNED NOT NULL, department_id BIGINT UNSIGNED NULL,
    name VARCHAR(150) NOT NULL, amount DECIMAL(14,2) NOT NULL, spent DECIMAL(14,2) NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'draft', version INT UNSIGNED NOT NULL DEFAULT 1,
    created_by BIGINT UNSIGNED NOT NULL, CONSTRAINT fk_budget_year FOREIGN KEY(fiscal_year_id) REFERENCES fiscal_years(id),
    CONSTRAINT fk_budget_creator FOREIGN KEY(created_by) REFERENCES users(id)`),
  table('vendors', `code VARCHAR(30) NOT NULL UNIQUE, name VARCHAR(180) NOT NULL, tax_id VARCHAR(60) NULL,
    email VARCHAR(160) NULL, phone VARCHAR(50) NULL, address VARCHAR(500) NULL, status VARCHAR(20) NOT NULL DEFAULT 'active',
    created_by BIGINT UNSIGNED NOT NULL, CONSTRAINT fk_vendor_creator FOREIGN KEY(created_by) REFERENCES users(id)`),
  table('bills', `vendor_id BIGINT UNSIGNED NOT NULL, bill_no VARCHAR(60) NOT NULL, bill_date DATE NOT NULL,
    due_date DATE NULL, description VARCHAR(500) NOT NULL, subtotal DECIMAL(14,2) NOT NULL, tax DECIMAL(14,2) NOT NULL DEFAULT 0,
    total DECIMAL(14,2) NOT NULL, paid DECIMAL(14,2) NOT NULL DEFAULT 0, status VARCHAR(20) NOT NULL DEFAULT 'draft',
    created_by BIGINT UNSIGNED NOT NULL, approved_by BIGINT UNSIGNED NULL, UNIQUE KEY uq_vendor_bill(vendor_id,bill_no),
    CONSTRAINT fk_bill_vendor FOREIGN KEY(vendor_id) REFERENCES vendors(id), CONSTRAINT fk_bill_creator FOREIGN KEY(created_by) REFERENCES users(id),
    CONSTRAINT fk_bill_approver FOREIGN KEY(approved_by) REFERENCES users(id)`),
  table('bill_lines', `bill_id BIGINT UNSIGNED NOT NULL, description VARCHAR(240) NOT NULL, amount DECIMAL(14,2) NOT NULL,
    expense_account_id BIGINT UNSIGNED NULL, CONSTRAINT fk_bill_line_bill FOREIGN KEY(bill_id) REFERENCES bills(id) ON DELETE CASCADE,
    CONSTRAINT fk_bill_line_account FOREIGN KEY(expense_account_id) REFERENCES chart_of_accounts(id)`),
];

export const down = ['DROP TABLE bill_lines','DROP TABLE bills','DROP TABLE vendors','DROP TABLE budgets'];
