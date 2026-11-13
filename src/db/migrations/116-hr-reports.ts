import type { QueryInterface } from 'sequelize';
import { createTable, dropTables, enumOf, idColumn, json, str, timestamps, uint } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_saved_reports', {
    id: { ...idColumn },
    code: str(64, false),
    name: str(200, false),
    queryType: enumOf(['HEADCOUNT', 'STAFFING', 'PAYROLL_SUMMARY', 'LEAVE', 'WORKLOAD'], false),
    params: json(true),
    lastRunAt: { type: 'DATETIME', allowNull: true },
    createdBy: uint(true),
    ...timestamps,
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_saved_reports']);
}
