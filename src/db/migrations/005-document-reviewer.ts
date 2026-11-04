import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const definition = await queryInterface.describeTable('application_documents');
  if (!definition.verified_by) {
    await queryInterface.addColumn('application_documents', 'verified_by', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: 'users', key: 'id' },
      onDelete: 'SET NULL',
    });
    await queryInterface.addIndex('application_documents', ['verified_by'], { name: 'idx_application_documents_verified_by' });
  }
}
