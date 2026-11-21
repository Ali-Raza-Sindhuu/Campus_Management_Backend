import { type QueryInterface } from 'sequelize';
import { actor, createTable, dropTables, json, str, uint, timestamps } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'admin_module_workspaces', {
    workspace_key: { ...str(30, false), primaryKey: true },
    data: json(false),
    revision: uint(false, 1),
    updated_by: actor(),
    ...timestamps,
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['admin_module_workspaces']);
}
