import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const versions = await queryInterface.describeTable('curriculum_versions');
  if (!versions.effective_admission_session_id) await queryInterface.addColumn('curriculum_versions', 'effective_admission_session_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'admission_sessions', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  const offerings = await queryInterface.describeTable('course_offerings');
  for (const [name, definition] of Object.entries({
    program_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'programs', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    curriculum_version_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'curriculum_versions', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'admission_sessions', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' },
    offering_code: { type: DataTypes.STRING(80), allowNull: true, unique: true }, registration_start: { type: DataTypes.DATEONLY, allowNull: true }, registration_end: { type: DataTypes.DATEONLY, allowNull: true },
  })) if (!offerings[name]) await queryInterface.addColumn('course_offerings', name, definition);
  const sections = await queryInterface.describeTable('course_offering_sections');
  if (!sections.section_name) await queryInterface.addColumn('course_offering_sections', 'section_name', { type: DataTypes.STRING(120), allowNull: false, defaultValue: 'Section' });
  await queryInterface.changeColumn('course_offerings', 'status', { type: DataTypes.ENUM('PLANNED', 'OPEN', 'CLOSED', 'CANCELLED', 'COMPLETED'), allowNull: false, defaultValue: 'PLANNED' });
  await queryInterface.removeIndex('course_offerings', 'uq_course_offering_term_purpose').catch(() => undefined);
  await queryInterface.addIndex('course_offerings', ['course_id', 'program_id', 'curriculum_version_id', 'admission_session_id', 'semester_id', 'offering_purpose'], { name: 'uq_course_offering_academic_scope', unique: true }).catch(() => undefined);
}
