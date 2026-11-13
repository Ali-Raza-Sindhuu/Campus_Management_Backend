import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dec, dropTables, enumOf, fk, idColumn, optionalFk, str, timestamps } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(
    queryInterface,
    'hr_teaching_areas',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      area: str(150, false),
      level: enumOf(['UNDERGRADUATE', 'GRADUATE', 'POSTGRADUATE'], false, 'UNDERGRADUATE'),
      ...timestamps,
    },
    [{ fields: ['employee_id'], name: 'idx_hr_teach_area_emp' }]
  );

  await createTable(
    queryInterface,
    'hr_course_competencies',
    {
      id: idColumn,
      employee_id: fk('hr_employees', false, 'CASCADE'),
      course_id: await optionalFk(queryInterface, 'courses', false, 'CASCADE'),
      status: enumOf(['PROPOSED', 'APPROVED', 'REVOKED'], false, 'PROPOSED'),
      approved_by: actor(),
      approved_at: date(true),
      ...timestamps,
    },
    [{ fields: ['employee_id', 'course_id'], name: 'uq_hr_emp_course_comp', unique: true }]
  );

  await createTable(
    queryInterface,
    'section_instructors',
    {
      id: idColumn,
      section_id: await optionalFk(queryInterface, 'course_offering_sections', false, 'CASCADE'),
      employee_id: fk('hr_employees', false, 'CASCADE'),
      role: enumOf(['LEAD', 'CO_INSTRUCTOR', 'LAB_INSTRUCTOR', 'TEACHING_ASSISTANT'], false, 'LEAD'),
      credit_share: dec(5, 2, false, 3.0),
      contact_hours_per_week: dec(4, 1, true),
      status: enumOf(['PLANNED', 'CONFIRMED', 'REPLACED', 'CANCELLED'], false, 'PLANNED'),
      replaced_by_id: fk('section_instructors', true, 'SET NULL'),
      start_date: date(false),
      end_date: date(true),
      override_reason: str(255, true),
      override_by: actor(),
      created_by: actor(),
      ...timestamps,
    },
    [{ fields: ['section_id', 'employee_id', 'role'], name: 'idx_sec_inst_sec_emp' }]
  );
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['section_instructors', 'hr_course_competencies', 'hr_teaching_areas']);
}
