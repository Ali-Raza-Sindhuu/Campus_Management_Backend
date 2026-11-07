import { DataTypes, type QueryInterface } from 'sequelize';

const actor = { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' };
export async function up(query: QueryInterface): Promise<void> {
  await query.createTable('programme_requirements', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
    program_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'programs', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    curriculum_version_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'curriculum_versions', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
    code: { type: DataTypes.STRING(60), allowNull: false }, name: { type: DataTypes.STRING(180), allowNull: false }, description: { type: DataTypes.TEXT, allowNull: true },
    category: { type: DataTypes.ENUM('TOTAL_CREDIT_HOURS', 'MANDATORY_COURSES', 'ELECTIVE_COURSES', 'ELECTIVE_CREDIT_HOURS', 'GENERAL_EDUCATION', 'CORE_COURSES', 'MAJOR_REQUIREMENTS', 'MINIMUM_CGPA', 'MINIMUM_GPA', 'COURSE_COMPLETION', 'PREREQUISITE_COMPLETION', 'OTHER'), allowNull: false },
    requirement_type: { type: DataTypes.ENUM('ALL', 'ANY', 'MINIMUM_COUNT', 'MINIMUM_CREDITS', 'MINIMUM_VALUE', 'BOOLEAN_COMPLETION'), allowNull: false }, required_value: { type: DataTypes.DECIMAL(9, 2), allowNull: true }, unit: { type: DataTypes.STRING(40), allowNull: true }, is_mandatory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, display_order: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 1 }, configuration: { type: DataTypes.JSON, allowNull: false }, effective_from: { type: DataTypes.DATEONLY, allowNull: true }, effective_until: { type: DataTypes.DATEONLY, allowNull: true }, is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true }, status: { type: DataTypes.ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' }, created_by: actor, updated_by: actor, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('programme_requirements', ['program_id', 'curriculum_version_id', 'code'], { unique: true, name: 'uq_programme_requirement_scope_code' });
  await query.addIndex('programme_requirements', ['program_id', 'category', 'is_active'], { name: 'idx_programme_requirement_category' });
  await query.createTable('programme_requirement_courses', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, requirement_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'programme_requirements', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' }, course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, elective_group_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'curriculum_elective_groups', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await query.addIndex('programme_requirement_courses', ['requirement_id', 'course_id'], { unique: true, name: 'uq_requirement_course' });
}
export async function down(query: QueryInterface): Promise<void> {
  await query.dropTable('programme_requirement_courses');
  await query.dropTable('programme_requirements');
}
