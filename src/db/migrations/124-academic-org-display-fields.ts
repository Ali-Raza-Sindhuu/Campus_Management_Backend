import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const units = await queryInterface.describeTable('academic_units');
  if (!units.short_name) {
    await queryInterface.addColumn('academic_units', 'short_name', { type: DataTypes.STRING(80), allowNull: true });
  }
  if (!units.head_name) {
    await queryInterface.addColumn('academic_units', 'head_name', { type: DataTypes.STRING(150), allowNull: true });
  }

  const departments = await queryInterface.describeTable('departments');
  if (!departments.short_name) {
    await queryInterface.addColumn('departments', 'short_name', { type: DataTypes.STRING(80), allowNull: true });
  }
  if (!departments.head_name) {
    await queryInterface.addColumn('departments', 'head_name', { type: DataTypes.STRING(150), allowNull: true });
  }
  if (!departments.established_on) {
    await queryInterface.addColumn('departments', 'established_on', { type: DataTypes.DATEONLY, allowNull: true });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const departments = await queryInterface.describeTable('departments');
  if (departments.established_on) await queryInterface.removeColumn('departments', 'established_on');
  if (departments.head_name) await queryInterface.removeColumn('departments', 'head_name');
  if (departments.short_name) await queryInterface.removeColumn('departments', 'short_name');

  const units = await queryInterface.describeTable('academic_units');
  if (units.head_name) await queryInterface.removeColumn('academic_units', 'head_name');
  if (units.short_name) await queryInterface.removeColumn('academic_units', 'short_name');
}
