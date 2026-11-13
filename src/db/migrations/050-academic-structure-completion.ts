import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const programs = await queryInterface.describeTable('programs');
  if (!programs.approved_intake_capacity) await queryInterface.addColumn('programs', 'approved_intake_capacity', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  if (!programs.default_section_capacity) await queryInterface.addColumn('programs', 'default_section_capacity', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  const sections = await queryInterface.describeTable('programme_cohort_sections');
  if (!sections.section_name) await queryInterface.addColumn('programme_cohort_sections', 'section_name', { type: DataTypes.STRING(120), allowNull: false, defaultValue: 'Section' });
}
