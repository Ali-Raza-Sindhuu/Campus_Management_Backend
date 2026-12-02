import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, idColumn, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;

  if (!(await queryInterface.tableExists('degree_levels'))) {
    await queryInterface.createTable('degree_levels', {
      id: idColumn,
      code: { type: DataTypes.STRING(30), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(120), allowNull: false },
      is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  await addColumns(queryInterface, 'programs', {
    degree_level_id: fk('degree_levels', true, 'RESTRICT'),
    launched_on: { type: DataTypes.DATEONLY, allowNull: true },
    duration_semesters: uint(true),
    max_duration_semesters: uint(true),
    total_credit_hours: uint(true),
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
  });

  await sequelize.query(`
    UPDATE programs
    SET
      short_name = LEFT(COALESCE(NULLIF(TRIM(short_name), ''), name), 60),
      duration_semesters = COALESCE(NULLIF(total_semesters, 0), NULLIF(duration_value, 0)),
      max_duration_semesters = COALESCE(NULLIF(maximum_semesters, 0), NULLIF(total_semesters, 0), NULLIF(duration_value, 0)),
      total_credit_hours = NULLIF(credit_hours, 0)
  `);

  const [invalidCode] = await sequelize.query<{ id: number }>(
    'SELECT id FROM programs WHERE CHAR_LENGTH(code) < 2 OR CHAR_LENGTH(code) > 10 OR code REGEXP \'[^A-Za-z0-9-]\' LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (invalidCode) {
    throw new Error(`Program ${invalidCode.id} has a code outside the new 2-10 character format; update it before rerunning migration 330.`);
  }
  const [duplicateCode] = await sequelize.query<{ code: string }>(
    'SELECT UPPER(code) AS code FROM programs GROUP BY UPPER(code) HAVING COUNT(*) > 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (duplicateCode) throw new Error(`Program code ${duplicateCode.code} is duplicated after uppercase normalization.`);
  await sequelize.query('UPDATE programs SET code = UPPER(code)');
  const [longName] = await sequelize.query<{ id: number }>(
    'SELECT id FROM programs WHERE CHAR_LENGTH(name) > 150 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (longName) throw new Error(`Program ${longName.id} has a name longer than 150 characters; shorten it before rerunning migration 330.`);
  const [duplicateName] = await sequelize.query<{ department_id: number; name: string }>(
    'SELECT department_id, name FROM programs GROUP BY department_id, name HAVING COUNT(*) > 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (duplicateName) {
    throw new Error(`Resolve duplicate program name "${duplicateName.name}" in department ${duplicateName.department_id} before rerunning migration 330.`);
  }

  await queryInterface.changeColumn('programs', 'degree_level_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
    references: { model: 'degree_levels', key: 'id' },
    onDelete: 'RESTRICT',
    onUpdate: 'CASCADE',
  });
  await queryInterface.changeColumn('programs', 'short_name', {
    type: DataTypes.STRING(60),
    allowNull: false,
  });
  await queryInterface.changeColumn('programs', 'code', {
    type: DataTypes.STRING(10),
    allowNull: false,
  });
  await queryInterface.changeColumn('programs', 'name', {
    type: DataTypes.STRING(150),
    allowNull: false,
  });

  for (const [table, indexName, fields, unique] of [
    ['programs', 'uq_program_department_name', ['department_id', 'name'], true],
    ['programs', 'idx_programs_degree_level_active', ['degree_level_id', 'is_active'], false],
  ] as const) {
    const indexes = await queryInterface.showIndex(table);
    if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === indexName)) {
      await queryInterface.addIndex(table, [...fields], { name: indexName, unique });
    }
  }
}

export async function down(): Promise<void> {
  // Forward-only: existing programs may now depend on these fields.
}
