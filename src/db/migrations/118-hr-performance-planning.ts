import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dropTables, enumOf, fk, idColumn, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_performance_goals', {
    id: idColumn,
    employee_id: fk('hr_employees', false, 'CASCADE'),
    title: str(200, false),
    category: str(80, false),
    target: text(),
    progress: uint(false, 0),
    status: enumOf(['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED'], false, 'NOT_STARTED'),
    due_date: date(false),
    created_by: actor(),
    ...timestamps,
  }, [{ fields: ['employee_id', 'status'], name: 'idx_hr_goal_employee_status' }]);

  await createTable(queryInterface, 'hr_development_plans', {
    id: idColumn,
    employee_id: fk('hr_employees', false, 'CASCADE'),
    objective: str(200, false),
    activity: text(false),
    owner: str(80, false),
    target_date: date(false),
    status: enumOf(['PLANNED', 'IN_PROGRESS', 'COMPLETED'], false, 'PLANNED'),
    created_by: actor(),
    ...timestamps,
  }, [{ fields: ['employee_id', 'status'], name: 'idx_hr_development_employee_status' }]);

  await createTable(queryInterface, 'hr_feedback_360', {
    id: idColumn,
    employee_id: fk('hr_employees', false, 'CASCADE'),
    reviewer_employee_id: fk('hr_employees', true, 'SET NULL'),
    relationship: enumOf(['MANAGER', 'PEER', 'DIRECT_REPORT', 'SELF']),
    strengths: text(false),
    improvement: text(false),
    visibility: enumOf(['PRIVATE', 'REVIEWERS', 'HR'], false, 'HR'),
    created_by: actor(),
    ...timestamps,
  }, [{ fields: ['employee_id', 'visibility'], name: 'idx_hr_feedback_employee_visibility' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_feedback_360', 'hr_development_plans', 'hr_performance_goals']);
}
