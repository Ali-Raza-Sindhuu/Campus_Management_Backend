import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('departments');
  if (!description.academic_unit_id) {
    await queryInterface.addColumn('departments', 'academic_unit_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'academic_units', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
  }
  await queryInterface.addIndex('departments', ['academic_unit_id', 'is_active'], { name: 'idx_departments_academic_unit_active' }).catch(() => undefined);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('departments');
  if (description.academic_unit_id) await queryInterface.removeColumn('departments', 'academic_unit_id');
}
