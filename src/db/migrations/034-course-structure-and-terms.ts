import { DataTypes, QueryTypes, type ModelAttributeColumnOptions, type QueryInterface } from 'sequelize';

/**
 * Course structure and term awareness.
 *
 *  - courses: theory/practical credit split (HEC notation 3 (2+1)), contact hours, course type,
 *    numbering level, grading mode, credit-bearing flag and summer eligibility
 *  - curriculum_courses.classification: HEC requirement categories (domain core/elective,
 *    interdisciplinary, capstone, internship, thesis, remedial, non-credit)
 *  - curriculum_semesters.typical_season: which term (Fall/Spring/Summer) a programme semester normally runs in
 *  - semesters.season: Fall/Spring/Summer/Winter marker for academic terms
 */
async function addColumnIfMissing(queryInterface: QueryInterface, table: string, column: string, definition: ModelAttributeColumnOptions): Promise<void> {
  const description = await queryInterface.describeTable(table);
  if (!description[column]) await queryInterface.addColumn(table, column, definition);
}
async function removeColumnIfPresent(queryInterface: QueryInterface, table: string, column: string): Promise<void> {
  const description = await queryInterface.describeTable(table);
  if (description[column]) await queryInterface.removeColumn(table, column);
}

const LEGACY_CLASSIFICATIONS = ['CORE', 'MAJOR', 'GENERAL_EDUCATION', 'ELECTIVE', 'UNIVERSITY_CORE', 'SUPPORTING'] as const;
const EXTENDED_CLASSIFICATIONS = [...LEGACY_CLASSIFICATIONS, 'INTERDISCIPLINARY', 'DOMAIN_CORE', 'DOMAIN_ELECTIVE', 'CAPSTONE', 'INTERNSHIP', 'THESIS', 'REMEDIAL', 'NON_CREDIT'] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  const columns: Record<string, ModelAttributeColumnOptions> = {
    theory_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    practical_credit_hours: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
    contact_hours_per_week: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    course_type: { type: DataTypes.ENUM('THEORY', 'LAB', 'THEORY_LAB', 'PROJECT', 'CAPSTONE', 'INTERNSHIP', 'THESIS', 'SEMINAR', 'WORKSHOP', 'FIELD_WORK'), allowNull: false, defaultValue: 'THEORY' },
    course_number_level: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    grading_mode: { type: DataTypes.ENUM('LETTER', 'PASS_FAIL', 'AUDIT', 'NON_GRADED'), allowNull: false, defaultValue: 'LETTER' },
    is_credit_bearing: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    is_summer_eligible: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  };
  const hadTheory = Boolean((await queryInterface.describeTable('courses')).theory_credit_hours);
  for (const [name, definition] of Object.entries(columns)) await addColumnIfMissing(queryInterface, 'courses', name, definition);
  // Existing catalogue rows are treated as pure-theory courses: 3 credit hours becomes 3 (3+0).
  if (!hadTheory) await queryInterface.sequelize.query('UPDATE courses SET theory_credit_hours = credit_hours, practical_credit_hours = 0', { type: QueryTypes.BULKUPDATE });
  await queryInterface.addIndex('courses', ['course_type', 'is_active'], { name: 'idx_courses_type_active' }).catch(() => undefined);

  await queryInterface.changeColumn('curriculum_courses', 'classification', { type: DataTypes.ENUM(...EXTENDED_CLASSIFICATIONS), allowNull: false, defaultValue: 'CORE' });
  await addColumnIfMissing(queryInterface, 'curriculum_semesters', 'typical_season', { type: DataTypes.ENUM('FALL', 'SPRING', 'SUMMER', 'ANY'), allowNull: false, defaultValue: 'ANY' });

  const hadSeason = Boolean((await queryInterface.describeTable('semesters')).season);
  await addColumnIfMissing(queryInterface, 'semesters', 'season', { type: DataTypes.ENUM('FALL', 'SPRING', 'SUMMER', 'WINTER'), allowNull: true });
  if (!hadSeason) await queryInterface.sequelize.query("UPDATE semesters SET season = 'SUMMER' WHERE term_type = 'SUMMER'", { type: QueryTypes.BULKUPDATE });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await removeColumnIfPresent(queryInterface, 'semesters', 'season');
  await removeColumnIfPresent(queryInterface, 'curriculum_semesters', 'typical_season');
  await queryInterface.sequelize.query(`UPDATE curriculum_courses SET classification = 'SUPPORTING' WHERE classification NOT IN (${LEGACY_CLASSIFICATIONS.map((value) => `'${value}'`).join(', ')})`, { type: QueryTypes.BULKUPDATE });
  await queryInterface.changeColumn('curriculum_courses', 'classification', { type: DataTypes.ENUM(...LEGACY_CLASSIFICATIONS), allowNull: false, defaultValue: 'CORE' });
  await queryInterface.removeIndex('courses', 'idx_courses_type_active').catch(() => undefined);
  for (const column of ['is_summer_eligible', 'is_credit_bearing', 'grading_mode', 'course_number_level', 'course_type', 'contact_hours_per_week', 'practical_credit_hours', 'theory_credit_hours']) await removeColumnIfPresent(queryInterface, 'courses', column);
}
