import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dec, dropTables, enumOf, fk, idColumn, json, optionalFk, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(
    queryInterface,
    'hr_workload_rules',
    {
      id: idColumn,
      code: { ...str(60, false), unique: true },
      academic_rank: str(60, true),
      employment_type: str(40, true),
      min_credit_hours: dec(4, 2, true),
      max_credit_hours: dec(4, 2, true),
      overload_threshold: dec(4, 2, true),
      supervision_credit: json(),
      effective_from: date(false),
      effective_until: date(true),
      status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
      enforcement_mode: enumOf(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
      source_note: text(true),
      ...timestamps,
    }
  );

  await createTable(
    queryInterface,
    'hr_overload_requests',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      semester_id: await optionalFk(queryInterface, 'semesters', false, 'CASCADE'),
      requested_credit_hours: dec(4, 2, false),
      reason: text(false),
      status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'], false, 'REQUESTED'),
      decided_by: actor(),
      decided_at: date(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'semester_id'], name: 'idx_hr_overload_emp_sem' }]
  );

  await createTable(
    queryInterface,
    'thesis_supervisions',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      supervision_role: enumOf(['SUPERVISOR', 'CO_SUPERVISOR'], false, 'SUPERVISOR'),
      level: enumOf(['MS_MPHIL', 'PHD']),
      student_user_id: fk('users', true, 'SET NULL'),
      student_admission_record_id: await optionalFk(queryInterface, 'student_admission_records', true, 'SET NULL'),
      thesis_title: str(255, false),
      start_date: date(false),
      end_date: date(true),
      status: enumOf(['ACTIVE', 'COMPLETED', 'WITHDRAWN', 'REASSIGNED'], false, 'ACTIVE'),
      credit_hours_per_semester: dec(4, 2, true, 1.5),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'status'], name: 'idx_thesis_sup_emp_status' }]
  );

  await createTable(
    queryInterface,
    'cohort_advisors',
    {
      id: idColumn,
      cohort_id: await optionalFk(queryInterface, 'programme_cohorts', false, 'CASCADE'),
      employee_id: fk('hr_employees', false, 'CASCADE'),
      start_date: date(false),
      end_date: date(true),
      status: enumOf(['ACTIVE', 'ENDED'], false, 'ACTIVE'),
      max_students: uint(true),
      ...timestamps,
    },
    [{ fields: ['cohort_id', 'employee_id'], name: 'idx_cohort_adv_cohort_emp' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'cohort_advisors',
    'thesis_supervisions',
    'hr_overload_requests',
    'hr_workload_rules',
  ]);
}
