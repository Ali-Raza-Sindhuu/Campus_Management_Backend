/** Sign-in state of applicant accounts — docs/13 §7.0 AD16. */
export const up = [
  `ALTER TABLE applicant_accounts
    ADD COLUMN must_change_password TINYINT(1) NOT NULL DEFAULT 0,
    ADD COLUMN failed_login_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
    ADD COLUMN locked_until DATETIME(3) NULL,
    ADD COLUMN last_login_at DATETIME(3) NULL`,
];
export const down = ['ALTER TABLE applicant_accounts DROP COLUMN must_change_password, DROP COLUMN failed_login_count, DROP COLUMN locked_until, DROP COLUMN last_login_at'];
