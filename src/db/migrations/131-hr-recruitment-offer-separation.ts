import type { QueryInterface } from 'sequelize';
import { addColumns, actor, dropColumns } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_offers', {
    created_by: actor(),
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumns(queryInterface, 'hr_offers', ['created_by']);
}
