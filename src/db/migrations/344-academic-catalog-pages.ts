import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

async function addColumnIfMissing(queryInterface: QueryInterface, tableName: string, columnName: string, definition: Parameters<QueryInterface['addColumn']>[2]): Promise<void> {
  const columns = await queryInterface.describeTable(tableName);
  if (!(columnName in columns)) await queryInterface.addColumn(tableName, columnName, definition);
}

async function ensureIndex(queryInterface: QueryInterface, tableName: string, name: string, fields: string[], unique = false): Promise<void> {
  const indexes = await queryInterface.sequelize.query<{ name: string }>(
    `SELECT INDEX_NAME AS name FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :tableName AND INDEX_NAME = :name`,
    { replacements: { tableName, name }, type: QueryTypes.SELECT },
  );
  if (!indexes.length) {
    await queryInterface.addIndex(tableName, fields, { name, unique });
  }
}

async function ensureConstraint(queryInterface: QueryInterface, tableName: string, name: string, fields: string[], referencedTable: string, onDelete: 'CASCADE' | 'SET NULL'): Promise<void> {
  const constraints = await queryInterface.sequelize.query<{ constraintName: string }>(
    `SELECT CONSTRAINT_NAME AS constraintName FROM information_schema.TABLE_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = :tableName AND CONSTRAINT_NAME = :name`,
    { replacements: { tableName, name }, type: QueryTypes.SELECT },
  );
  if (!constraints.length) {
    await queryInterface.addConstraint(tableName, {
      fields,
      type: 'foreign key',
      name,
      references: { table: referencedTable, field: 'id' },
      onDelete,
      onUpdate: 'CASCADE',
    });
  }
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumnIfMissing(queryInterface, 'academic_catalog_pages', 'title', { type: DataTypes.STRING(255), allowNull: true });
  await addColumnIfMissing(queryInterface, 'academic_catalog_pages', 'status', { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'DRAFT' });
  await addColumnIfMissing(queryInterface, 'academic_catalog_pages', 'published_at', { type: DataTypes.DATE, allowNull: true });
  await addColumnIfMissing(queryInterface, 'academic_catalog_pages', 'created_by', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  await addColumnIfMissing(queryInterface, 'academic_catalog_pages', 'updated_by', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  await addColumnIfMissing(queryInterface, 'courses', 'is_short_course', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });

  if (!(await queryInterface.tableExists('academic_catalog_page_banners'))) {
    await queryInterface.createTable('academic_catalog_page_banners', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      public_ref: { type: DataTypes.STRING(64), allowNull: false },
      original_name: { type: DataTypes.STRING(255), allowNull: false },
      storage_path: { type: DataTypes.STRING(500), allowNull: false },
      mime_type: { type: DataTypes.STRING(100), allowNull: false },
      size_bytes: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      uploaded_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  if (!(await queryInterface.tableExists('academic_catalog_page_slug_history'))) {
    await queryInterface.createTable('academic_catalog_page_slug_history', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      catalog_page_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false },
      slug: { type: DataTypes.STRING(190), allowNull: false },
      is_current: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      actor_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  await ensureIndex(queryInterface, 'academic_catalog_page_banners', 'uq_ac_catalog_banner_public_ref', ['public_ref'], true);
  await ensureIndex(queryInterface, 'academic_catalog_page_slug_history', 'uq_ac_catalog_slug_history_slug', ['slug'], true);
  await ensureIndex(queryInterface, 'academic_catalog_page_slug_history', 'idx_ac_catalog_slug_page', ['catalog_page_id', 'is_current']);
  await ensureIndex(queryInterface, 'academic_catalog_pages', 'idx_ac_catalog_status_type_updated', ['status', 'target_type', 'updated_at']);
  await ensureIndex(queryInterface, 'courses', 'idx_course_short_status', ['is_short_course', 'status']);
  await ensureConstraint(queryInterface, 'academic_catalog_pages', 'fk_ac_catalog_banner_file', ['banner_file_id'], 'academic_catalog_page_banners', 'SET NULL');
  await ensureConstraint(queryInterface, 'academic_catalog_page_slug_history', 'fk_ac_catalog_slug_page', ['catalog_page_id'], 'academic_catalog_pages', 'CASCADE');

  await queryInterface.sequelize.query(
    `UPDATE academic_catalog_pages cp JOIN programs p ON p.id = cp.target_id
     SET cp.title = COALESCE(NULLIF(cp.title, ''), p.name)
     WHERE cp.target_type = 'PROGRAM'`,
    { type: QueryTypes.UPDATE },
  );
  await queryInterface.sequelize.query(
    `UPDATE academic_catalog_pages cp JOIN courses c ON c.id = cp.target_id
     SET cp.title = COALESCE(NULLIF(cp.title, ''), c.name)
     WHERE cp.target_type = 'COURSE'`,
    { type: QueryTypes.UPDATE },
  );
  await queryInterface.sequelize.query(
    `UPDATE courses c JOIN academic_catalog_pages cp ON cp.target_type = 'COURSE' AND cp.target_id = c.id
     SET c.is_short_course = 1
     WHERE cp.is_short_course = 1`,
    { type: QueryTypes.UPDATE },
  );
  await queryInterface.sequelize.query(
    `UPDATE academic_catalog_pages
     SET seo_title = COALESCE(NULLIF(seo_title, ''), title),
         seo_description = COALESCE(NULLIF(seo_description, ''), summary),
         status = CASE
           WHEN COALESCE(TRIM(title), '') <> '' AND COALESCE(TRIM(slug), '') <> ''
             AND COALESCE(TRIM(summary), '') <> '' AND COALESCE(TRIM(description), '') <> ''
           THEN 'PUBLISHED' ELSE 'DRAFT' END,
         published_at = CASE
           WHEN COALESCE(TRIM(title), '') <> '' AND COALESCE(TRIM(slug), '') <> ''
             AND COALESCE(TRIM(summary), '') <> '' AND COALESCE(TRIM(description), '') <> ''
           THEN COALESCE(published_at, created_at, NOW()) ELSE NULL END`,
    { type: QueryTypes.UPDATE },
  );
  await queryInterface.sequelize.query(
    `INSERT IGNORE INTO academic_catalog_page_slug_history (catalog_page_id, slug, is_current, actor_id, created_at)
     SELECT id, slug, 1, created_by, COALESCE(created_at, NOW()) FROM academic_catalog_pages`,
    { type: QueryTypes.INSERT },
  );

  const permissions = [
    ['academic.catalog_page.view', 'View academic catalog pages'],
    ['academic.catalog_page.create', 'Create academic catalog pages'],
    ['academic.catalog_page.update', 'Update academic catalog pages'],
    ['academic.catalog_page.delete', 'Delete academic catalog pages'],
    ['academic.catalog_page.publish', 'Publish academic catalog pages'],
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
