import { DataTypes, type ModelAttributeColumnOptions, type QueryInterface } from 'sequelize';

/**
 * Academic structure foundation (HEC-aligned).
 *
 *  - degree_types gain a structured `award_level` (ADP, Bachelor, MS, PhD, Diploma, Certificate, ...)
 *  - programme_structure_rules: effective-dated, configurable rule sets per degree type
 *    (semesters, credit-hour ranges, course load, summer-term rules, minimum CGPA ...)
 *  - programs gain structured duration / semester / intake / accreditation fields so that
 *    degree programmes, diplomas and short courses can all be described.
 */
const actor = { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' } as const;
const timestamps = { created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } };

async function addColumnIfMissing(queryInterface: QueryInterface, table: string, column: string, definition: ModelAttributeColumnOptions): Promise<void> {
  const description = await queryInterface.describeTable(table);
  if (!description[column]) await queryInterface.addColumn(table, column, definition);
}
async function removeColumnIfPresent(queryInterface: QueryInterface, table: string, column: string): Promise<void> {
  const description = await queryInterface.describeTable(table);
  if (description[column]) await queryInterface.removeColumn(table, column);
}

export const AWARD_LEVELS = ['SHORT_COURSE', 'CERTIFICATE', 'DIPLOMA', 'ASSOCIATE_DEGREE', 'BACHELOR', 'POST_GRADUATE_DIPLOMA', 'MASTER', 'MPHIL', 'DOCTORATE'] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumnIfMissing(queryInterface, 'degree_types', 'award_level', { type: DataTypes.ENUM(...AWARD_LEVELS), allowNull: true });
  await addColumnIfMissing(queryInterface, 'degree_types', 'is_degree_granting', { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true });

  if (!(await queryInterface.tableExists('programme_structure_rules'))) {
    await queryInterface.createTable('programme_structure_rules', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      degree_type_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'degree_types', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
      code: { type: DataTypes.STRING(60), allowNull: false, unique: true },
      name: { type: DataTypes.STRING(180), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      effective_from: { type: DataTypes.DATEONLY, allowNull: false },
      effective_until: { type: DataTypes.DATEONLY, allowNull: true },
      status: { type: DataTypes.ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED'), allowNull: false, defaultValue: 'DRAFT' },
      /** ADVISORY: compliance problems are reported as warnings. STRICT: they block submit/publish of a curriculum version. */
      enforcement_mode: { type: DataTypes.ENUM('ADVISORY', 'STRICT'), allowNull: false, defaultValue: 'ADVISORY' },
      entry_qualification: { type: DataTypes.STRING(120), allowNull: true },
      assessment_system: { type: DataTypes.ENUM('SEMESTER', 'ANNUAL', 'MODULAR'), allowNull: false, defaultValue: 'SEMESTER' },
      is_credit_bearing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      /** Number of regular semesters planned in the curriculum (e.g. BS: 8, ADP: 4, MS/MPhil: 3-4). */
      minimum_regular_semesters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      maximum_regular_semesters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      /** Longest time a student may take to complete the award, expressed in regular semesters. */
      maximum_completion_semesters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      minimum_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      maximum_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      general_education_minimum_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      general_education_completion_semester: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      major_minimum_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      major_maximum_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      interdisciplinary_minimum_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      coursework_minimum_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      thesis_minimum_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      capstone_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      internship_credits: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      regular_load_minimum: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      regular_load_maximum: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      regular_load_exception_maximum: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      summer_load_maximum: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
      summer_regular_courses_allowed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
      minimum_graduation_cgpa: { type: DataTypes.DECIMAL(3, 2), allowNull: true },
      source_note: { type: DataTypes.TEXT, allowNull: true },
      created_by: actor,
      updated_by: actor,
      ...timestamps,
    });
    await queryInterface.addIndex('programme_structure_rules', ['degree_type_id', 'effective_from'], { name: 'uq_structure_rule_type_effective', unique: true });
    await queryInterface.addIndex('programme_structure_rules', ['degree_type_id', 'status'], { name: 'idx_structure_rule_type_status' });
  }

  const programColumns: Record<string, ModelAttributeColumnOptions> = {
    total_semesters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    minimum_semesters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    maximum_semesters: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    duration_value: { type: DataTypes.DECIMAL(6, 2), allowNull: true },
    duration_unit: { type: DataTypes.ENUM('YEARS', 'SEMESTERS', 'MONTHS', 'WEEKS', 'HOURS'), allowNull: true },
    total_contact_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    is_credit_bearing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    entry_requirement: { type: DataTypes.STRING(255), allowNull: true },
    accreditation_body: { type: DataTypes.STRING(80), allowNull: true },
    programme_status: { type: DataTypes.ENUM('PLANNED', 'ACTIVE', 'SUSPENDED', 'PHASED_OUT', 'CLOSED'), allowNull: false, defaultValue: 'ACTIVE' },
    delivery_mode: { type: DataTypes.ENUM('ON_CAMPUS', 'ONLINE', 'HYBRID'), allowNull: false, defaultValue: 'ON_CAMPUS' },
    intake_terms: { type: DataTypes.JSON, allowNull: true },
  };
  for (const [name, definition] of Object.entries(programColumns)) await addColumnIfMissing(queryInterface, 'programs', name, definition);
  await queryInterface.addIndex('programs', ['programme_status', 'is_active'], { name: 'idx_programs_status_active' }).catch(() => undefined);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.removeIndex('programs', 'idx_programs_status_active').catch(() => undefined);
  for (const column of ['intake_terms', 'delivery_mode', 'programme_status', 'accreditation_body', 'entry_requirement', 'is_credit_bearing', 'total_contact_hours', 'duration_unit', 'duration_value', 'maximum_semesters', 'minimum_semesters', 'total_semesters']) await removeColumnIfPresent(queryInterface, 'programs', column);
  if (await queryInterface.tableExists('programme_structure_rules')) await queryInterface.dropTable('programme_structure_rules');
  await removeColumnIfPresent(queryInterface, 'degree_types', 'is_degree_granting');
  await removeColumnIfPresent(queryInterface, 'degree_types', 'award_level');
}
