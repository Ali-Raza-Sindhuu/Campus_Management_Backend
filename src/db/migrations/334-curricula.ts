import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;

  await addColumns(queryInterface, 'curricula', {
    specialization_id: fk('academic_specializations', true, 'RESTRICT'),
    total_credit_hours: uint(false, 0),
    notes: { type: DataTypes.TEXT, allowNull: true },
  });

  await addColumns(queryInterface, 'curriculum_versions', {
    notes: { type: DataTypes.TEXT, allowNull: true },
  });

  await queryInterface.changeColumn('curriculum_versions', 'status', {
    type: DataTypes.ENUM(
      'DRAFT',
      'PENDING_REVIEW',
      'APPROVED',
      'ACTIVE',
      'RETIRED',
      'REJECTED',
      'PUBLISHED',
      'SUPERSEDED',
      'ARCHIVED',
    ),
    allowNull: false,
    defaultValue: 'DRAFT',
  });

  await addColumns(queryInterface, 'curriculum_courses', {
    position: uint(false, 1),
  });
  await sequelize.query(
    'UPDATE curriculum_courses SET position = display_order WHERE position IS NULL OR position = 0',
    { type: QueryTypes.UPDATE },
  );

  const indexes = await queryInterface.showIndex('curricula');
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_curricula_program_specialization')) {
    await queryInterface.addIndex(
      'curricula',
      ['program_id', 'specialization_id', 'is_active'],
      { name: 'idx_curricula_program_specialization' },
    );
  }
  const versionIndexes = await queryInterface.showIndex('curriculum_versions');
  if (!Array.isArray(versionIndexes) || !versionIndexes.some((index: { name?: string }) => index.name === 'idx_curriculum_versions_active_scope')) {
    await queryInterface.addIndex(
      'curriculum_versions',
      ['curriculum_id', 'status', 'effective_admission_session_id'],
      { name: 'idx_curriculum_versions_active_scope' },
    );
  }

  for (const [code, name] of [
    ['academic.curriculum.view', 'View academic curricula'],
    ['academic.curriculum.create', 'Create academic curricula'],
    ['academic.curriculum.update', 'Update academic curricula'],
    ['academic.curriculum.delete', 'Delete academic curricula'],
    ['academic.curriculum.approve', 'Approve academic curricula'],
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
