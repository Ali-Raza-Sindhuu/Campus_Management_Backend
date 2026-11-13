import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dateTime, dec, dropTables, enumOf, fk, idColumn, json, money, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const RUN_TYPES = ['REGULAR', 'CORRECTION', 'SUPPLEMENTARY', 'FINAL_SETTLEMENT'] as const;
  const RUN_STATUSES = ['DRAFT', 'CALCULATED', 'REVIEWED', 'APPROVED', 'LOCKED', 'PAID', 'REVERSED'] as const;
  const INPUT_TYPES = ['BONUS', 'ALLOWANCE', 'DEDUCTION', 'OVERLOAD_HOURS', 'VISITING_HOURS', 'ARREARS', 'ADJUSTMENT'] as const;

  await createTable(
    queryInterface,
    'hr_payroll_periods',
    {
      id: idColumn,
      code: { ...str(40, false), unique: true }, // e.g. "2026-11"
      period_start: date(false),
      period_end: date(false),
      pay_date: date(false),
      status: enumOf(['OPEN', 'CLOSED'], false, 'OPEN'),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_payroll_inputs',
    {
      id: idColumn,
      period_id: fk('hr_payroll_periods', false, 'CASCADE'),
      employee_id: fk('hr_employees', false, 'CASCADE'),
      input_type: enumOf(INPUT_TYPES),
      component_id: fk('hr_salary_components', true, 'SET NULL'),
      quantity: dec(6, 2, true),
      amount: money(true),
      reason: text(false),
      status: enumOf(['PENDING', 'APPROVED', 'REJECTED'], false, 'APPROVED'),
      created_by: actor(),
      approved_by: actor(),
      ...timestamps,
    },
    [{ fields: ['period_id', 'employee_id'], name: 'idx_hr_pay_input_per_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_payroll_runs',
    {
      id: idColumn,
      period_id: fk('hr_payroll_periods', false, 'CASCADE'),
      run_type: enumOf(RUN_TYPES, false, 'REGULAR'),
      status: enumOf(RUN_STATUSES, false, 'DRAFT'),
      prepared_by: actor(),
      reviewed_by: actor(),
      approved_by: actor(),
      locked_at: dateTime(true),
      totals: json(),
      warnings: json(),
      corrects_run_id: fk('hr_payroll_runs', true, 'SET NULL'),
      ...timestamps,
    },
    [{ fields: ['period_id', 'status'], name: 'idx_hr_pay_run_per_status' }]
  );

  await createTable(
    queryInterface,
    'hr_payroll_run_employees',
    {
      id: idColumn,
      run_id: fk('hr_payroll_runs', false, 'CASCADE'),
      employee_id: fk('hr_employees', false, 'CASCADE'),
      compensation_id: fk('hr_compensations', true, 'SET NULL'),
      days_in_period: uint(false, 30),
      payable_days: dec(5, 2, false, 30.0),
      unpaid_leave_days: dec(5, 2, false, 0),
      gross: money(false),
      total_deductions: money(false),
      net: money(false),
      employer_cost: money(false),
      flags: json(),
      ...timestamps,
    },
    [{ fields: ['run_id', 'employee_id'], name: 'uq_hr_run_emp', unique: true }]
  );

  await createTable(
    queryInterface,
    'hr_payroll_run_lines',
    {
      id: idColumn,
      run_employee_id: fk('hr_payroll_run_employees', false, 'CASCADE'),
      component_id: fk('hr_salary_components', true, 'SET NULL'),
      component_code: str(40, false),
      description: str(150, false),
      line_type: enumOf(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']),
      amount: money(false),
      is_taxable: uint(false, 1),
      source: enumOf(['STRUCTURE', 'ATTENDANCE', 'OVERLOAD', 'VISITING', 'LOAN', 'ADJUSTMENT', 'ARREARS', 'STATUTORY'], false, 'STRUCTURE'),
      ...timestamps,
    },
    [{ fields: ['run_employee_id'], name: 'idx_hr_run_line_emp' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'hr_payroll_run_lines',
    'hr_payroll_run_employees',
    'hr_payroll_runs',
    'hr_payroll_inputs',
    'hr_payroll_periods',
  ]);
}
