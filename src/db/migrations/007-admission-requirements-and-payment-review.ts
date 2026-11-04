import { DataTypes, type ModelAttributeColumnOptions, type QueryInterface } from 'sequelize';

async function addColumnIfMissing(
  queryInterface: QueryInterface,
  tableName: string,
  columnName: string,
  definition: ModelAttributeColumnOptions,
): Promise<void> {
  const description = await queryInterface.describeTable(tableName);
  if (!description[columnName]) await queryInterface.addColumn(tableName, columnName, definition);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumnIfMissing(queryInterface, 'program_admission_sessions', 'required_qualifications', {
    type: DataTypes.JSON,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, 'program_admission_sessions', 'required_documents', {
    type: DataTypes.JSON,
    allowNull: true,
  });
  await addColumnIfMissing(queryInterface, 'payments', 'verification_remarks', {
    type: DataTypes.TEXT,
    allowNull: true,
  });
}
