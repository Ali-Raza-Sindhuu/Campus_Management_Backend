import { QueryTypes, type QueryInterface } from 'sequelize';

const indexName = 'access_groups_name_unique';

function hasIndex(indexes: object, name: string): boolean {
  return Array.isArray(indexes) && indexes.some((index: unknown) =>
    index !== null && typeof index === 'object' && 'name' in index && index.name === name,
  );
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('access_groups'))) return;
  const [duplicate] = await queryInterface.sequelize.query<{ name: string; count: number }>(
    'SELECT name, COUNT(*) AS count FROM access_groups GROUP BY name HAVING COUNT(*) > 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (duplicate) {
    throw new Error(`Cannot enforce unique access-group names; duplicate name found: ${duplicate.name}`);
  }
  const indexes = await queryInterface.showIndex('access_groups');
  if (!hasIndex(indexes, indexName)) {
    await queryInterface.addIndex('access_groups', ['name'], { unique: true, name: indexName });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('access_groups'))) return;
  const indexes = await queryInterface.showIndex('access_groups');
  if (hasIndex(indexes, indexName)) {
    await queryInterface.removeIndex('access_groups', indexName);
  }
}
