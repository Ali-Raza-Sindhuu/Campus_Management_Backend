import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, uint } from '../migrationHelpers.js';

type IndexRow = { name: string };

async function addIndexIfMissing(
  queryInterface: QueryInterface,
  table: string,
  fields: string[],
  name: string,
  unique = false,
): Promise<void> {
  const indexes = await queryInterface.showIndex(table) as IndexRow[];
  if (indexes.some((index) => index.name === name)) return;
  await queryInterface.addIndex(table, fields, { name, unique });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  if (!(await queryInterface.tableExists('admission_merit_runs'))) {
    await queryInterface.createTable('admission_merit_runs', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      cycle_id: fk('admission_sessions', false, 'RESTRICT'),
      round_number: uint(false),
      scope_type: { type: DataTypes.STRING(20), allowNull: false },
      program_offering_id: fk('program_admission_sessions', true, 'RESTRICT'),
      scope_key: { type: DataTypes.STRING(80), allowNull: false },
      status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'DRAFT' },
      frozen_snapshot: { type: DataTypes.JSON, allowNull: false },
      generated_by: fk('users', true, 'SET NULL'),
      generated_at: { type: DataTypes.DATE, allowNull: false },
      reviewed_by: fk('users', true, 'SET NULL'),
      reviewed_at: { type: DataTypes.DATE, allowNull: true },
      approved_by: fk('users', true, 'SET NULL'),
      approved_at: { type: DataTypes.DATE, allowNull: true },
      published_by: fk('users', true, 'SET NULL'),
      published_at: { type: DataTypes.DATE, allowNull: true },
      superseded_by: fk('admission_merit_runs', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_merit_runs', ['cycle_id', 'round_number', 'scope_key'], 'uq_admission_merit_run_scope', true);
  await addIndexIfMissing(queryInterface, 'admission_merit_runs', ['cycle_id', 'status', 'round_number'], 'idx_admission_merit_run_cycle_status');

  if (!(await queryInterface.tableExists('admission_merit_list_entries'))) {
    await queryInterface.createTable('admission_merit_list_entries', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      run_id: fk('admission_merit_runs', false, 'CASCADE'),
      application_id: fk('admission_applications', false, 'RESTRICT'),
      program_admission_session_id: fk('program_admission_sessions', true, 'RESTRICT'),
      quota_code: { type: DataTypes.STRING(40), allowNull: true },
      outcome: { type: DataTypes.STRING(20), allowNull: false },
      rank_position: uint(true),
      preference_rank: uint(true),
      merit_score: { type: DataTypes.DECIMAL(9, 4), allowNull: true },
      score_breakdown: { type: DataTypes.JSON, allowNull: false },
      frozen_inputs: { type: DataTypes.JSON, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  await addIndexIfMissing(queryInterface, 'admission_merit_list_entries', ['run_id', 'application_id'], 'uq_admission_merit_run_application', true);
  await addIndexIfMissing(queryInterface, 'admission_merit_list_entries', ['run_id', 'program_admission_session_id', 'quota_code', 'outcome', 'rank_position'], 'idx_admission_merit_entry_cutoff');
  await addIndexIfMissing(queryInterface, 'admission_merit_list_entries', ['application_id', 'run_id'], 'idx_admission_merit_entry_application');

  await addColumns(queryInterface, 'admission_applications', {
    merit_stage: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'NOT_RUN' },
    merit_run_id: fk('admission_merit_runs', true, 'SET NULL'),
  });
  await addIndexIfMissing(queryInterface, 'admission_applications', ['admission_session_id', 'merit_stage'], 'idx_admission_application_merit_stage');

  const permissions = ['view', 'generate', 'approve', 'publish', 'override'];
  for (const action of permissions) {
    const code = `admission.merit_list.${action}`;
    const name = `Admission merit list ${action}`;
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
       FROM roles role
       JOIN system_permissions permission ON permission.code = :code
       WHERE role.name IN ('SUPER_ADMIN', 'ADMIN', 'ADMISSION_MANAGER', 'ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only: merit runs and their application stage references are audit records.
}
