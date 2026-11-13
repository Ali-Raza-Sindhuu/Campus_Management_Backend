import type { QueryInterface } from 'sequelize';
import { actor, addColumns, createTable, dateTime, dec, dropColumns, dropTables, enumOf, fk, idColumn, json, optionalFk, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const ROLE_TYPES = [
    'HEAD_OF_DEPARTMENT',
    'DEAN',
    'PROGRAMME_COORDINATOR',
    'COMMITTEE_MEMBER',
    'COMMITTEE_CHAIR',
    'DIRECTOR',
    'OTHER',
  ] as const;

  const LETTER_TYPES = [
    'APPOINTMENT',
    'CONTRACT',
    'CONFIRMATION',
    'EXTENSION',
    'PROMOTION',
    'TRANSFER',
    'EXPERIENCE',
    'RELIEVING',
    'OFFER',
    'WARNING',
    'OTHER',
  ] as const;

  await createTable(
    queryInterface,
    'hr_role_assignments',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      role_type: enumOf(ROLE_TYPES),
      scope_type: enumOf(['DEPARTMENT', 'ACADEMIC_UNIT', 'OFFICE', 'PROGRAMME', 'COMMITTEE']),
      scope_id: uint(true),
      committee_code: str(60, true),
      start_date: dateTime(false),
      end_date: dateTime(true),
      workload_relief_credit_hours: dec(5, 2, true),
      status: enumOf(['ACTIVE', 'ENDED'], false, 'ACTIVE'),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_hr_role_assign_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_letters',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      letter_type: enumOf(LETTER_TYPES),
      letter_number: { ...str(80, false), unique: true },
      subject: str(255, false),
      body_html: text(false),
      data: json(),
      status: enumOf(['ISSUED', 'REVOKED'], false, 'ISSUED'),
      issued_by: actor(),
      issued_at: dateTime(false),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'letter_type'], name: 'idx_hr_letter_emp_type' }]
  );

  // Add head_employee_id to departments
  if (await queryInterface.tableExists('departments')) {
    await addColumns(queryInterface, 'departments', {
      head_employee_id: await optionalFk(queryInterface, 'hr_employees', true, 'SET NULL'),
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('departments')) {
    await dropColumns(queryInterface, 'departments', ['head_employee_id']);
  }
  await dropTables(queryInterface, ['hr_letters', 'hr_role_assignments']);
}
