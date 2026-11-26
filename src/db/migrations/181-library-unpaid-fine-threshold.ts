import { type QueryInterface } from 'sequelize';
import { addColumns, dropColumns, money } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'library_settings', {
    unpaid_fine_threshold: money(false, 0),
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumns(queryInterface, 'library_settings', ['unpaid_fine_threshold']);
}
