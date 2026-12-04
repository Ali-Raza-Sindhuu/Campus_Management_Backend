import { DataTypes, type QueryInterface } from 'sequelize';

type IndexRow = { name: string };
async function idx(query: QueryInterface, table: string, fields: string[], name: string, unique = false) {
  const rows = await query.showIndex(table) as IndexRow[];
  if (!rows.some((row) => row.name === name)) await query.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await queryInterface.createTable('admission_test_marks', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    candidate_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_candidates', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    test_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_entry_tests', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    marks_obtained: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    is_absent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    entry1_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    entry1_entered_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    entry1_entered_at: { type: DataTypes.DATE, allowNull: true },
    entry2_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    entry2_entered_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    entry2_entered_at: { type: DataTypes.DATE, allowNull: true },
    mismatch: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    resolved_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    resolved_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    resolved_at: { type: DataTypes.DATE, allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'ENTRY1' },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_marks', ['candidate_id'], 'uq_admission_test_marks_candidate', true);
  await idx(queryInterface, 'admission_test_marks', ['session_id', 'status'], 'idx_admission_test_marks_session');

  await queryInterface.createTable('admission_test_mark_grid_versions', {
    session_id: { type: DataTypes.INTEGER.UNSIGNED, primaryKey: true, references: { model: 'admission_test_sessions', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    grid_version: { type: DataTypes.STRING(64), allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  }).catch(() => undefined);

  await queryInterface.createTable('admission_test_mark_amendments', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    marks_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_test_marks', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    old_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    new_marks: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    old_is_absent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    new_is_absent: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    reason: { type: DataTypes.TEXT, allowNull: false },
    requested_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    requested_at: { type: DataTypes.DATE, allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'PENDING' },
    approved_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    approved_at: { type: DataTypes.DATE, allowNull: true },
  }).catch(() => undefined);
  await idx(queryInterface, 'admission_test_mark_amendments', ['marks_id', 'status'], 'idx_admission_test_mark_amendment');

  await queryInterface.addColumn('admission_test_sessions', 'marks_status', {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: 'ENTRY',
  }).catch(() => undefined);
  await queryInterface.addColumn('admission_entry_tests', 'results_published', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  }).catch(() => undefined);

  const permissions = [
    ...['entry', 'verify', 'lock', 'amend', 'amend_approve', 'publish', 'view'].map((action) => [`admission.test_marks.${action}`, `Admission test marks ${action}`]),
  ];
  for (const [code, name] of permissions) {
    await sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES (:code,:name,NULL,NOW(),NOW())', { replacements: { code, name } });
    await sequelize.query(`INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r JOIN system_permissions p ON p.code=:code WHERE r.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`, { replacements: { code } });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.removeColumn('admission_entry_tests', 'results_published').catch(() => undefined);
  await queryInterface.removeColumn('admission_test_sessions', 'marks_status').catch(() => undefined);
  for (const table of ['admission_test_mark_amendments', 'admission_test_mark_grid_versions', 'admission_test_marks']) {
    if (await queryInterface.tableExists(table)) await queryInterface.dropTable(table);
  }
}
