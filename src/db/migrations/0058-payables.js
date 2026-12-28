/** Vendor bill payments and budgets by expense account — docs/13 §10.0 rules F25, F26. `budgets.spent` is no longer used. */
export const up = [
  'ALTER TABLE budgets ADD COLUMN expense_account_id BIGINT UNSIGNED NULL AFTER fiscal_year_id, ADD UNIQUE KEY uq_budget_account (fiscal_year_id, expense_account_id), ADD CONSTRAINT fk_budget_account FOREIGN KEY (expense_account_id) REFERENCES chart_of_accounts (id)',
  `CREATE TABLE bill_payments (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, bill_id BIGINT UNSIGNED NOT NULL, bank_account_id BIGINT UNSIGNED NOT NULL, amount DECIMAL(14,2) NOT NULL, paid_on DATE NOT NULL,
    method VARCHAR(20) NOT NULL, reference VARCHAR(120) NULL, paid_by BIGINT UNSIGNED NOT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_bill_payments_bill (bill_id),
    CONSTRAINT fk_bill_payment_bill FOREIGN KEY (bill_id) REFERENCES bills (id), CONSTRAINT fk_bill_payment_bank FOREIGN KEY (bank_account_id) REFERENCES bank_accounts (id), CONSTRAINT fk_bill_payment_user FOREIGN KEY (paid_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];
export const down = ['DROP TABLE bill_payments', 'ALTER TABLE budgets DROP FOREIGN KEY fk_budget_account, DROP KEY uq_budget_account, DROP COLUMN expense_account_id'];
