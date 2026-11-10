import { DataTypes, type QueryInterface } from 'sequelize';

/** Adds the remaining foundation relationships and optional summer-term marker. */
export async function up(queryInterface: QueryInterface): Promise<void> {
  const semesterColumns = await queryInterface.describeTable('semesters');
  if (!semesterColumns.term_type) {
    await queryInterface.addColumn('semesters', 'term_type', { type: DataTypes.ENUM('REGULAR', 'SUMMER'), allowNull: false, defaultValue: 'REGULAR' });
  }
  if (!(await queryInterface.tableExists('course_corequisites'))) {
    await queryInterface.createTable('course_corequisites', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
      corequisite_course_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'courses', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' },
      is_mandatory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
      description: { type: DataTypes.TEXT, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('course_corequisites', ['course_id', 'corequisite_course_id'], { name: 'uq_course_corequisite', unique: true });
    await queryInterface.addIndex('course_corequisites', ['corequisite_course_id'], { name: 'idx_course_corequisite_target' });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  if (await queryInterface.tableExists('course_corequisites')) await queryInterface.dropTable('course_corequisites');
  const semesterColumns = await queryInterface.describeTable('semesters');
  if (semesterColumns.term_type) await queryInterface.removeColumn('semesters', 'term_type');
}
