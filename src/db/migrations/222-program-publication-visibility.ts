import type { QueryInterface } from 'sequelize';
import { addColumns, bool, dropColumns } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'programs', {
    is_public: bool(false),
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropColumns(queryInterface, 'programs', ['is_public']);
}
