import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('degrees');
  if (!description.degree_type_id) {
    await queryInterface.addColumn('degrees', 'degree_type_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'degree_types', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' });
  }
  await queryInterface.addIndex('degrees', ['degree_type_id', 'is_active'], { name: 'idx_degrees_type_active' }).catch(() => undefined);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('degrees');
  if (description.degree_type_id) await queryInterface.removeColumn('degrees', 'degree_type_id');
}
