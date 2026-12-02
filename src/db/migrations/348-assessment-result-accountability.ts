import type { QueryInterface } from 'sequelize';
import { addColumns, dropColumns, fk } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'academic_result_records', {
    compiled_by: fk('users', true, 'SET NULL'),
    submitted_by: fk('users', true, 'SET NULL'),
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  // Rollback drops the attribution data recorded after this migration.
  await dropColumns(queryInterface, 'academic_result_records', ['submitted_by', 'compiled_by']);
}
