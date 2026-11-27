import type { QueryInterface } from 'sequelize';
import { addColumns, dateTime, dec, dropColumns, idColumn, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('hr_payroll_runs')) {
    const indexes = await queryInterface.showIndex('hr_payroll_runs') as Array<{ name?: string }>;
    if (!indexes.some((index) => index.name === 'uq_hr_payroll_run_period_type')) {
      await queryInterface.addIndex('hr_payroll_runs', ['period_id', 'run_type'], { name: 'uq_hr_payroll_run_period_type', unique: true });
    }
  }
  if (await queryInterface.tableExists('hr_attendance')) {
    const indexes = await queryInterface.showIndex('hr_attendance') as Array<{ name?: string }>;
    if (!indexes.some((index) => index.name === 'uq_hr_att_emp_date')) {
      await queryInterface.addIndex('hr_attendance', ['employee_id', 'attendance_date'], { name: 'uq_hr_att_emp_date', unique: true });
    }
  }
  if (await queryInterface.tableExists('hr_appraisals')) await addColumns(queryInterface, 'hr_appraisals', { version: uint(false, 0) });
  if (await queryInterface.tableExists('hr_leave_balances')) return;
  if (!(await queryInterface.tableExists('hr_leave_ledger'))) return;
  await queryInterface.createTable('hr_leave_balances', {
    id: idColumn,
    employee_id: uint(false),
    leave_type_id: uint(false),
    balance_days: dec(10, 2, false, 0),
    updated_at: dateTime(false),
    created_at: dateTime(false),
  });
  await queryInterface.addIndex('hr_leave_balances', ['employee_id', 'leave_type_id'], { name: 'uq_hr_leave_balance_emp_type', unique: true });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('hr_leave_balances')) await queryInterface.dropTable('hr_leave_balances');
  if (await queryInterface.tableExists('hr_appraisals')) await dropColumns(queryInterface, 'hr_appraisals', ['version']);
  if (await queryInterface.tableExists('hr_payroll_runs')) await queryInterface.removeIndex('hr_payroll_runs', 'uq_hr_payroll_run_period_type').catch(() => undefined);
  if (await queryInterface.tableExists('hr_attendance')) await queryInterface.removeIndex('hr_attendance', 'uq_hr_att_emp_date').catch(() => undefined);
}
