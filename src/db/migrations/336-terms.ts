import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';
import { addColumns, date, text } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  await addColumns(queryInterface, 'semesters', {
    add_drop_end: date(),
    withdrawal_deadline: date(),
    result_publish_date: date(),
    type: { type: DataTypes.ENUM('fall', 'spring', 'summer', 'other'), allowNull: false, defaultValue: 'other' },
    notes: text(),
  });

  await sequelize.query(`
    UPDATE semesters
    SET type = CASE
      WHEN season = 'FALL' THEN 'fall'
      WHEN season = 'SPRING' THEN 'spring'
      WHEN season = 'SUMMER' THEN 'summer'
      WHEN term_type = 'SUMMER' THEN 'summer'
      ELSE 'other'
    END
  `, { type: QueryTypes.UPDATE });

  await queryInterface.changeColumn('semesters', 'status', {
    type: DataTypes.ENUM(
      'DRAFT',
      'UPCOMING',
      'ACTIVE',
      'GRADING',
      'COMPLETED',
      'ARCHIVED',
      'planned',
      'registration_open',
      'in_progress',
      'exams',
      'grading',
      'closed',
    ),
    allowNull: false,
    defaultValue: 'planned',
  });
  await queryInterface.changeColumn('semesters', 'status', {
    type: DataTypes.ENUM(
      'planned',
      'registration_open',
      'in_progress',
      'exams',
      'grading',
      'closed',
    ),
    allowNull: false,
    defaultValue: 'planned',
  });
  await sequelize.query(`
    UPDATE semesters SET status = CASE status
      WHEN 'ACTIVE' THEN 'in_progress'
      WHEN 'GRADING' THEN 'grading'
      WHEN 'COMPLETED' THEN 'closed'
      WHEN 'UPCOMING' THEN 'planned'
      WHEN 'ARCHIVED' THEN 'closed'
      ELSE 'planned'
    END
  `, { type: QueryTypes.UPDATE });

  const indexes = await queryInterface.showIndex('semesters');
  for (const [name, fields] of [
    ['uq_terms_year_name_ci', ['academic_year_id', 'name']],
    ['uq_terms_year_sequence', ['academic_year_id', 'sequence_number']],
  ] as const) {
    if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === name)) {
      await queryInterface.addIndex('semesters', [...fields], { name, unique: true });
    }
  }
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_terms_year_dates')) {
    await queryInterface.addIndex('semesters', ['academic_year_id', 'start_date', 'end_date'], { name: 'idx_terms_year_dates' });
  }
  if (!Array.isArray(indexes) || !indexes.some((index: { name?: string }) => index.name === 'idx_terms_status_current')) {
    await queryInterface.addIndex('semesters', ['status', 'is_current'], { name: 'idx_terms_status_current' });
  }

  for (const [code, name] of [
    ['academic.term.view', 'View academic terms'],
    ['academic.term.create', 'Create academic terms'],
    ['academic.term.update', 'Update academic terms'],
    ['academic.term.delete', 'Delete academic terms'],
    ['academic.term.transition', 'Transition academic terms'],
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
