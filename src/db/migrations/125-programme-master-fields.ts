import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const programs = await queryInterface.describeTable('programs');
  if (!programs.short_name) {
    await queryInterface.addColumn('programs', 'short_name', { type: DataTypes.STRING(80), allowNull: true });
  }
  if (!programs.hec_code) {
    await queryInterface.addColumn('programs', 'hec_code', { type: DataTypes.STRING(80), allowNull: true });
  }
  if (!programs.academic_level) {
    await queryInterface.addColumn('programs', 'academic_level', { type: DataTypes.STRING(40), allowNull: true });
  }
  if (!programs.study_mode) {
    await queryInterface.addColumn('programs', 'study_mode', { type: DataTypes.STRING(40), allowNull: true });
  }
  if (!programs.minimum_percentage) {
    await queryInterface.addColumn('programs', 'minimum_percentage', { type: DataTypes.DECIMAL(5, 2), allowNull: true });
  }
  if (!programs.allowed_shifts) {
    await queryInterface.addColumn('programs', 'allowed_shifts', { type: DataTypes.JSON, allowNull: true });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const programs = await queryInterface.describeTable('programs');
  if (programs.allowed_shifts) await queryInterface.removeColumn('programs', 'allowed_shifts');
  if (programs.minimum_percentage) await queryInterface.removeColumn('programs', 'minimum_percentage');
  if (programs.study_mode) await queryInterface.removeColumn('programs', 'study_mode');
  if (programs.academic_level) await queryInterface.removeColumn('programs', 'academic_level');
  if (programs.hec_code) await queryInterface.removeColumn('programs', 'hec_code');
  if (programs.short_name) await queryInterface.removeColumn('programs', 'short_name');
}
