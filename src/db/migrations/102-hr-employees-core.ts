import { QueryTypes, type QueryInterface } from 'sequelize';
import { actor, bool, char, createTable, createdOnly, date, dropTables, enumOf, fk, idColumn, str, text, timestamps } from '../hrMigrationHelpers.js';

export const EMPLOYMENT_TYPES = [
  'PERMANENT',
  'TENURE_TRACK',
  'CONTRACT',
  'VISITING',
  'ADJUNCT',
  'PART_TIME',
  'PROBATION',
  'INTERN',
] as const;

export const EMPLOYEE_STATUSES = [
  'CANDIDATE',
  'ONBOARDING',
  'ACTIVE',
  'ON_LEAVE',
  'SUSPENDED',
  'NOTICE',
  'SEPARATED',
  'RETIRED',
  'ARCHIVED',
] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(
    queryInterface,
    'hr_employees',
    {
      id: idColumn,
      employee_number: { ...str(60, false), unique: true },
      user_id: { ...fk('users', true, 'SET NULL'), unique: true },
      category: enumOf(['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT']),
      employment_type: enumOf(EMPLOYMENT_TYPES, false, 'CONTRACT'),
      status: enumOf(EMPLOYEE_STATUSES, false, 'ONBOARDING'),
      first_name: str(80, false),
      middle_name: str(80, true),
      last_name: str(80, false),
      full_name: str(240, false),
      father_or_husband_name: str(150, true),
      gender: enumOf(['MALE', 'FEMALE', 'OTHER'], true),
      date_of_birth: date(true),
      nationality: char(2, false),
      is_foreign_national: bool(false),
      cnic: char(13, true),
      cnic_active_key: { ...char(13, true), unique: true },
      passport_number: str(40, true),
      marital_status: enumOf(['SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED'], true),
      blood_group: str(10, true),
      personal_email: str(150, true),
      personal_phone: str(40, true),
      official_email: str(150, true),
      photo_path: str(255, true),
      primary_department_id: fk('departments', true, 'SET NULL'),
      primary_office_id: fk('org_offices', true, 'SET NULL'),
      reporting_manager_employee_id: fk('hr_employees', true, 'SET NULL'),
      joining_date: date(true),
      confirmation_date: date(true),
      previous_employee_id: fk('hr_employees', true, 'SET NULL'),
      created_by: actor(),
      updated_by: actor(),
      ...timestamps,
    },
    [
      { fields: ['status'], name: 'idx_hr_emp_status' },
      { fields: ['category'], name: 'idx_hr_emp_category' },
      { fields: ['primary_department_id'], name: 'idx_hr_emp_dept' },
      { fields: ['primary_office_id'], name: 'idx_hr_emp_office' },
      { fields: ['full_name'], name: 'idx_hr_emp_fullname' },
      { fields: ['cnic'], name: 'idx_hr_emp_cnic' },
    ]
  );

  await createTable(
    queryInterface,
    'hr_employee_status_history',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      from_status: enumOf(EMPLOYEE_STATUSES),
      to_status: enumOf(EMPLOYEE_STATUSES),
      effective_date: date(false),
      reason: text(true),
      changed_by: actor(),
      ...createdOnly,
    },
    [{ fields: ['employee_id', 'created_at'], name: 'idx_hr_emp_status_hist' }]
  );

  await createTable(
    queryInterface,
    'hr_employee_change_log',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      field_name: str(80, false),
      old_value: text(true),
      new_value: text(true),
      changed_by: actor(),
      source: enumOf(['HR', 'SELF_SERVICE', 'IMPORT', 'SYSTEM'], false, 'HR'),
      ...createdOnly,
    },
    [{ fields: ['employee_id', 'created_at'], name: 'idx_hr_emp_change_log' }]
  );

  // Add foreign key from hr_employee_number_registry.employee_id -> hr_employees.id
  if (await queryInterface.tableExists('hr_employee_number_registry')) {
    const fks = (await queryInterface.getForeignKeyReferencesForTable('hr_employee_number_registry')) as Array<{ columnName: string }>;
    if (!fks.some((f) => f.columnName === 'employee_id')) {
      await queryInterface.addConstraint('hr_employee_number_registry', {
        fields: ['employee_id'],
        type: 'foreign key',
        name: 'fk_hr_number_reg_employee',
        references: { table: 'hr_employees', field: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      });
    }
  }

  // Migrate legacy teachers_user table if it exists
  if (await queryInterface.tableExists('teachers_user')) {
    const teachers = await queryInterface.sequelize.query<{
      id: number;
      user_id: number;
      account_status: string;
      created_at: Date;
    }>('SELECT id, user_id, account_status, created_at FROM teachers_user', {
      type: QueryTypes.SELECT,
    });

    for (const t of teachers) {
      const [user] = await queryInterface.sequelize.query<{ id: number; name: string; email: string }>(
        'SELECT id, name, email FROM users WHERE id = :id',
        { replacements: { id: t.user_id }, type: QueryTypes.SELECT }
      );
      if (!user) continue;

      const [existingEmp] = await queryInterface.sequelize.query<{ id: number }>(
        'SELECT id FROM hr_employees WHERE user_id = :userId',
        { replacements: { userId: user.id }, type: QueryTypes.SELECT }
      );
      if (existingEmp) continue;

      const nameParts = user.name.trim().split(/\s+/);
      const firstName = nameParts[0] || 'Teacher';
      const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : 'Faculty';
      const empNum = `TCH-${String(t.id).padStart(4, '0')}`;
      const status = t.account_status === 'ACTIVE' ? 'ACTIVE' : 'ONBOARDING';

      const [res] = await queryInterface.sequelize.query(
        `INSERT INTO hr_employees (employee_number, user_id, category, employment_type, status, first_name, last_name, full_name, nationality, is_foreign_national, official_email, created_at, updated_at)
         VALUES (:empNum, :userId, 'FACULTY', 'CONTRACT', :status, :firstName, :lastName, :fullName, 'PK', 0, :email, NOW(), NOW())`,
        {
          replacements: {
            empNum,
            userId: user.id,
            status,
            firstName,
            lastName,
            fullName: user.name,
            email: user.email,
          },
          type: QueryTypes.INSERT,
        }
      );

      const empId = typeof res === 'number' ? res : (res as any)?.insertId;
      if (empId) {
        await queryInterface.sequelize.query(
          `INSERT IGNORE INTO hr_employee_number_registry (employee_number, format_id, scope_key, sequence_value, employee_id, status, issued_at, created_at, updated_at)
           VALUES (:empNum, NULL, 'LEGACY', :seq, :empId, 'ASSIGNED', NOW(), NOW(), NOW())`,
          {
            replacements: { empNum, seq: t.id, empId },
            type: QueryTypes.INSERT,
          }
        );
      }
    }
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_employee_change_log', 'hr_employee_status_history', 'hr_employees']);
}
