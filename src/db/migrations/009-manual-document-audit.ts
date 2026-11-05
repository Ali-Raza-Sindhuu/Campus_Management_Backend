import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('application_documents');
  if (!description.uploaded_by) await queryInterface.addColumn('application_documents', 'uploaded_by', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' });
}
