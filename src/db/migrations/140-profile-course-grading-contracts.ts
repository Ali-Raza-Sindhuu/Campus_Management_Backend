import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, createTable, dropColumns, dropTables, fk, idColumn, timestamps, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'users', {
    avatar_url: { type: DataTypes.STRING(500), allowNull: true },
    version: uint(false, 0),
  });
  await addColumns(queryInterface, 'courses', { version: uint(false, 0) });
  await addColumns(queryInterface, 'course_categories', { version: uint(false, 0) });

  await createTable(queryInterface, 'programme_grading_assignments', {
    id: idColumn,
    program_id: fk('programs'),
    admission_session_id: fk('admission_sessions', true, 'RESTRICT'),
    grading_system_version_id: fk('grading_system_versions'),
    version: uint(false, 0),
    ended_at: { type: DataTypes.DATE, allowNull: true },
    ended_by: fk('users', true, 'SET NULL'),
    created_by: fk('users', true, 'SET NULL'),
    updated_by: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [
    { fields: ['program_id', 'admission_session_id'], name: 'idx_programme_grading_assignment_scope' },
    { fields: ['grading_system_version_id'], name: 'idx_programme_grading_assignment_version' },
  ]);
  await createTable(queryInterface, 'programme_grading_assignment_scopes', {
    scope_key: { type: DataTypes.STRING(80), primaryKey: true },
    assignment_id: fk('programme_grading_assignments', false, 'CASCADE'),
    created_at: { type: DataTypes.DATE, allowNull: false },
  }, [{ fields: ['assignment_id'], name: 'uq_programme_grading_active_assignment', unique: true }]);
  await createTable(queryInterface, 'programme_grading_assignment_history', {
    id: idColumn,
    assignment_id: fk('programme_grading_assignments', false, 'RESTRICT'),
    action: { type: DataTypes.STRING(30), allowNull: false },
    from_version: uint(),
    to_version: uint(false),
    reason: { type: DataTypes.TEXT, allowNull: true },
    actor_id: fk('users', true, 'SET NULL'),
    ...timestamps,
  }, [{ fields: ['assignment_id', 'created_at'], name: 'idx_programme_grading_assignment_history' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, [
    'programme_grading_assignment_history',
    'programme_grading_assignment_scopes',
    'programme_grading_assignments',
  ]);
  for (const table of ['course_categories', 'courses', 'users']) {
    if (await queryInterface.tableExists(table)) {
      const columns = table === 'users' ? ['version', 'avatar_url'] : ['version'];
      await dropColumns(queryInterface, table, columns);
    }
  }
}
