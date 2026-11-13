import type { QueryInterface } from 'sequelize';
import { actor, createTable, dateTime, dropTables, enumOf, fk, idColumn, json, str, text, timestamps } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(
    queryInterface,
    'hr_payslips',
    {
      id: idColumn,
      run_employee_id: { ...fk('hr_payroll_run_employees', false, 'CASCADE'), unique: true },
      payslip_number: { ...str(80, false), unique: true },
      body_html: text(false),
      data: json(),
      issued_at: dateTime(false),
      first_viewed_at: dateTime(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_payroll_exports',
    {
      id: idColumn,
      run_id: fk('hr_payroll_runs', false, 'CASCADE'),
      export_type: enumOf(['BANK_ADVICE', 'JOURNAL', 'STATUTORY']),
      file_name: str(255, false),
      content_hash: str(128, false),
      generated_by: actor(),
      ...timestamps,
    },
    [{ fields: ['run_id', 'export_type'], name: 'idx_hr_pay_export_run_type' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_payroll_exports', 'hr_payslips']);
}
