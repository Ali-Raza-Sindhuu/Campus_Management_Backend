import type { QueryInterface } from 'sequelize';
import { addColumns, dropColumns, text } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_onboarding_tasks', {
    completion_remarks: text(true),
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumns(queryInterface, 'hr_onboarding_tasks', ['completion_remarks']);
}
