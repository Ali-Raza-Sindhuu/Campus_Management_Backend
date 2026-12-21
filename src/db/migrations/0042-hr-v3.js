/**
 * HR v3 — docs/13 §11.0 rules HR1–HR20 and docs/02 §M11.
 * Encrypted CNIC with a lookup hash, bank and pay-scale placement, BPS increments, heads/deans as employees,
 * recruitment interview/offer/hire facts, payroll segregation of duties and payslip proration.
 */
export const up = [
  `ALTER TABLE employees ADD COLUMN cnic_hash CHAR(64) NULL AFTER cnic_ciphertext, ADD COLUMN cnic_masked VARCHAR(20) NULL AFTER cnic_hash,
    ADD COLUMN marital_status VARCHAR(20) NULL AFTER gender, ADD COLUMN bank_name VARCHAR(100) NULL, ADD COLUMN bank_iban VARCHAR(34) NULL,
    ADD COLUMN pay_scale_id BIGINT UNSIGNED NULL, ADD COLUMN pay_stage SMALLINT UNSIGNED NULL,
    ADD UNIQUE KEY uq_employees_cnic_hash (cnic_hash),
    ADD CONSTRAINT fk_employee_pay_scale FOREIGN KEY (pay_scale_id) REFERENCES pay_scales(id)`,
  'ALTER TABLE pay_scales ADD COLUMN annual_increment DECIMAL(12,2) NOT NULL DEFAULT 0 AFTER min_salary',
  'ALTER TABLE departments ADD COLUMN hod_employee_id BIGINT UNSIGNED NULL AFTER hod_name, ADD CONSTRAINT fk_department_hod_employee FOREIGN KEY (hod_employee_id) REFERENCES employees(id)',
  'ALTER TABLE faculties ADD COLUMN dean_employee_id BIGINT UNSIGNED NULL AFTER dean_title, ADD CONSTRAINT fk_faculty_dean_employee FOREIGN KEY (dean_employee_id) REFERENCES employees(id)',
  `ALTER TABLE candidate_applications ADD COLUMN interview_at DATETIME NULL, ADD COLUMN panel_score DECIMAL(4,2) NULL,
    ADD COLUMN panel_remarks VARCHAR(1000) NULL, ADD COLUMN offered_salary DECIMAL(12,2) NULL, ADD COLUMN offered_joining_date DATE NULL,
    ADD COLUMN rejection_reason VARCHAR(500) NULL, ADD COLUMN employee_id BIGINT UNSIGNED NULL, ADD COLUMN version INT UNSIGNED NOT NULL DEFAULT 1,
    ADD CONSTRAINT fk_candidate_application_employee FOREIGN KEY (employee_id) REFERENCES employees(id)`,
  'ALTER TABLE payroll_runs ADD COLUMN calculated_by BIGINT UNSIGNED NULL AFTER calculated_at, ADD UNIQUE KEY uq_payroll_runs_month (month), ADD CONSTRAINT fk_payroll_run_calculator FOREIGN KEY (calculated_by) REFERENCES users(id)',
  'ALTER TABLE payslips ADD COLUMN paid_days DECIMAL(5,2) NULL AFTER employee_id, ADD COLUMN absent_days DECIMAL(5,2) NOT NULL DEFAULT 0 AFTER paid_days, ADD COLUMN previous_net DECIMAL(12,2) NULL AFTER net',
];

export const down = [
  'ALTER TABLE payslips DROP COLUMN previous_net, DROP COLUMN absent_days, DROP COLUMN paid_days',
  'ALTER TABLE payroll_runs DROP FOREIGN KEY fk_payroll_run_calculator, DROP INDEX uq_payroll_runs_month, DROP COLUMN calculated_by',
  'ALTER TABLE candidate_applications DROP FOREIGN KEY fk_candidate_application_employee, DROP COLUMN interview_at, DROP COLUMN panel_score, DROP COLUMN panel_remarks, DROP COLUMN offered_salary, DROP COLUMN offered_joining_date, DROP COLUMN rejection_reason, DROP COLUMN employee_id, DROP COLUMN version',
  'ALTER TABLE faculties DROP FOREIGN KEY fk_faculty_dean_employee, DROP COLUMN dean_employee_id',
  'ALTER TABLE departments DROP FOREIGN KEY fk_department_hod_employee, DROP COLUMN hod_employee_id',
  'ALTER TABLE pay_scales DROP COLUMN annual_increment',
  'ALTER TABLE employees DROP FOREIGN KEY fk_employee_pay_scale, DROP INDEX uq_employees_cnic_hash, DROP COLUMN cnic_hash, DROP COLUMN cnic_masked, DROP COLUMN marital_status, DROP COLUMN bank_name, DROP COLUMN bank_iban, DROP COLUMN pay_scale_id, DROP COLUMN pay_stage',
];
