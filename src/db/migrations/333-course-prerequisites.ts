import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  const table = await queryInterface.describeTable('course_prerequisites');

  if (!table.is_active) {
    await queryInterface.addColumn('course_prerequisites', 'is_active', {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    });
  }
  if (!table.created_by) {
    await queryInterface.addColumn('course_prerequisites', 'created_by', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
  }
  if (!table.updated_by) {
    await queryInterface.addColumn('course_prerequisites', 'updated_by', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    });
  }

  const indexes = await queryInterface.showIndex('course_prerequisites');
  for (const index of Array.isArray(indexes) ? indexes as Array<{ name?: string }> : []) {
    if (index.name === 'uq_course_prerequisite') {
      await queryInterface.removeIndex('course_prerequisites', 'uq_course_prerequisite').catch(() => undefined);
    }
  }
  const remaining = await queryInterface.showIndex('course_prerequisites');
  if (!Array.isArray(remaining) || !remaining.some((index: { name?: string }) => index.name === 'uq_course_prerequisite_type')) {
    await queryInterface.addIndex(
      'course_prerequisites',
      ['course_id', 'prerequisite_course_id', 'relation_type'],
      { name: 'uq_course_prerequisite_type', unique: true },
    );
  }
  if (!Array.isArray(remaining) || !remaining.some((index: { name?: string }) => index.name === 'idx_course_relation_active')) {
    await queryInterface.addIndex(
      'course_prerequisites',
      ['course_id', 'relation_type', 'is_active'],
      { name: 'idx_course_relation_active' },
    );
  }
  if (!Array.isArray(remaining) || !remaining.some((index: { name?: string }) => index.name === 'idx_course_relation_target')) {
    await queryInterface.addIndex(
      'course_prerequisites',
      ['prerequisite_course_id', 'relation_type', 'is_active'],
      { name: 'idx_course_relation_target' },
    );
  }

  for (const [code, name] of [
    ['academic.prerequisite.view', 'View academic course prerequisites'],
    ['academic.prerequisite.create', 'Create academic course prerequisites'],
    ['academic.prerequisite.update', 'Update academic course prerequisites'],
    ['academic.prerequisite.delete', 'Delete academic course prerequisites'],
  ] as const) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN','ADMIN','ACADEMIC_MANAGER','ACADEMIC_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only deployment migration.
}
