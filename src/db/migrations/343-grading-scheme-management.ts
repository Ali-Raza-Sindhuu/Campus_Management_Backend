import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

async function addColumnIfMissing(queryInterface: QueryInterface, table: string, column: string, definition: object): Promise<void> {
  const columns = await queryInterface.describeTable(table);
  if (!(column in columns)) await queryInterface.addColumn(table, column, definition as never);
}

async function addIndexIfMissing(queryInterface: QueryInterface, table: string, name: string, fields: string[], unique = false): Promise<void> {
  const indexes = await queryInterface.showIndex(table);
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === name)) {
    await queryInterface.addIndex(table, fields, { name, unique });
  }
}

async function addVersionForeignKeyIfMissing(queryInterface: QueryInterface, table: string, constraintName: string): Promise<void> {
  const [existing] = await queryInterface.sequelize.query<{ constraint_name: string }>(
    `SELECT CONSTRAINT_NAME AS constraint_name
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = :table
       AND COLUMN_NAME = 'grading_system_version_id'
       AND REFERENCED_TABLE_NAME = 'grading_system_versions'
     LIMIT 1`,
    { replacements: { table }, type: QueryTypes.SELECT },
  );
  if (!existing) {
    await queryInterface.addConstraint(table, {
      fields: ['grading_system_version_id'],
      type: 'foreign key',
      name: constraintName,
      references: { table: 'grading_system_versions', field: 'id' },
      onDelete: 'RESTRICT',
      onUpdate: 'CASCADE',
    });
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumnIfMissing(queryInterface, 'grading_systems', 'status', {
    type: DataTypes.ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED'),
    allowNull: false,
    defaultValue: 'ACTIVE',
  });
  await addColumnIfMissing(queryInterface, 'grading_systems', 'is_default', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
  await addColumnIfMissing(queryInterface, 'grade_scales', 'is_special', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
  await addColumnIfMissing(queryInterface, 'grade_scales', 'counts_in_gpa', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true,
  });
  await addColumnIfMissing(queryInterface, 'academic_result_records', 'grading_system_version_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, 'student_course_registrations', 'grading_system_version_id', {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: true,
  });
  await addVersionForeignKeyIfMissing(queryInterface, 'academic_result_records', 'fk_academic_result_grading_version');
  await addVersionForeignKeyIfMissing(queryInterface, 'student_course_registrations', 'fk_registration_grading_version');

  await queryInterface.sequelize.query(
    "UPDATE grading_systems SET status = IF(is_active = 1, 'ACTIVE', 'INACTIVE')",
    { type: QueryTypes.UPDATE },
  );
  await queryInterface.sequelize.query(
    `UPDATE grade_scales
     SET is_special = IF(minimum_percentage IS NULL AND maximum_percentage IS NULL, 1, 0),
         counts_in_gpa = IF(minimum_percentage IS NULL AND maximum_percentage IS NULL, 0, 1)`,
    { type: QueryTypes.UPDATE },
  );

  const [duplicateNames] = await queryInterface.sequelize.query<{ name: string; duplicate_count: number }>(
    'SELECT name, COUNT(*) AS duplicate_count FROM grading_systems GROUP BY name HAVING COUNT(*) > 1 LIMIT 1',
    { type: QueryTypes.SELECT },
  );
  if (duplicateNames) throw new Error(`Cannot enforce unique grading scheme names while "${duplicateNames.name}" is duplicated`);

  await addIndexIfMissing(queryInterface, 'grading_systems', 'uq_grading_system_name', ['name'], true);
  await addIndexIfMissing(queryInterface, 'academic_result_records', 'idx_result_grading_version', ['grading_system_version_id']);
  await addIndexIfMissing(queryInterface, 'student_course_registrations', 'idx_registration_grading_version', ['grading_system_version_id']);

  const [defaultVersion] = await queryInterface.sequelize.query<{ id: number; grading_system_id: number }>(
    `SELECT gv.id, gv.grading_system_id
     FROM grading_system_versions gv
     JOIN grading_systems gs ON gs.id = gv.grading_system_id
     WHERE gv.status = 'PUBLISHED' AND gs.is_active = 1
     ORDER BY gv.is_default DESC,
       (gv.effective_from <= CURRENT_DATE() AND (gv.effective_until IS NULL OR gv.effective_until >= CURRENT_DATE())) DESC,
       gv.effective_from DESC, gv.version_number DESC, gv.id DESC
     LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  await queryInterface.sequelize.query('UPDATE grading_systems SET is_default = 0', { type: QueryTypes.UPDATE });
  await queryInterface.sequelize.query('UPDATE grading_system_versions SET is_default = 0', { type: QueryTypes.UPDATE });
  if (defaultVersion) {
    await queryInterface.sequelize.query(
      'UPDATE grading_systems SET is_default = 1 WHERE id = :systemId',
      { replacements: { systemId: defaultVersion.grading_system_id }, type: QueryTypes.UPDATE },
    );
    await queryInterface.sequelize.query(
      'UPDATE grading_system_versions SET is_default = 1 WHERE id = :versionId',
      { replacements: { versionId: defaultVersion.id }, type: QueryTypes.UPDATE },
    );
  }

  const permissions = [
    ['academic.grading_scheme.view', 'View grading schemes'],
    ['academic.grading_scheme.create', 'Create grading schemes'],
    ['academic.grading_scheme.update', 'Update grading schemes'],
    ['academic.grading_scheme.delete', 'Delete grading schemes'],
    ['academic.grading_scheme.validate', 'Validate grading schemes'],
    ['academic.grading_scheme.clone', 'Clone grading schemes'],
    ['academic.grading_scheme.default', 'Set the default grading scheme'],
    ['academic.grading_scheme.archive', 'Archive grading schemes'],
    ['academic.grading_scheme.convert', 'Convert marks using grading schemes'],
    ['academic.grading_scheme.approve', 'Approve grading scheme versions'],
    ['academic.grading_scheme.publish', 'Publish grading scheme versions'],
  ] as const;
  for (const [code, name] of permissions) {
    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW() FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'ACADEMIC_MANAGER', 'ACADEMIC_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only deployment migration.
}
