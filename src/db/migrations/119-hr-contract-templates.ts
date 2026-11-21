import type { QueryInterface } from 'sequelize';
import { actor, createTable, dropTables, enumOf, idColumn, json, str, timestamps } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_contract_templates', {
    id: idColumn,
    code: str(60, false),
    name: str(180, false),
    employment_type: enumOf(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']),
    terms: json(false),
    status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
    created_by: actor(),
    ...timestamps,
  }, [{ fields: ['code'], name: 'uq_hr_contract_template_code', unique: true }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_contract_templates']);
}
