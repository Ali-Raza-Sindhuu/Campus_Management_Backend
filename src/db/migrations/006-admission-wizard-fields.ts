import { DataTypes, type ModelAttributeColumnOptions, type QueryInterface } from 'sequelize';

async function addColumnIfMissing(queryInterface: QueryInterface, tableName: string, columnName: string, definition: ModelAttributeColumnOptions): Promise<void> {
  const description = await queryInterface.describeTable(tableName);
  if (!description[columnName]) await queryInterface.addColumn(tableName, columnName, definition);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  const profileColumns: Record<string, ModelAttributeColumnOptions> = {
    first_name: { type: DataTypes.STRING(80), allowNull: true },
    middle_name: { type: DataTypes.STRING(80), allowNull: true },
    last_name: { type: DataTypes.STRING(80), allowNull: true },
    father_name: { type: DataTypes.STRING(150), allowNull: true },
    permanent_address: { type: DataTypes.TEXT, allowNull: true },
    city: { type: DataTypes.STRING(100), allowNull: true },
    state_province: { type: DataTypes.STRING(100), allowNull: true },
    postal_code: { type: DataTypes.STRING(20), allowNull: true },
    country: { type: DataTypes.STRING(80), allowNull: true },
  };
  for (const [name, definition] of Object.entries(profileColumns)) await addColumnIfMissing(queryInterface, 'student_profiles', name, definition);
  await addColumnIfMissing(queryInterface, 'academic_records', 'roll_number', { type: DataTypes.STRING(80), allowNull: true });
  await addColumnIfMissing(queryInterface, 'academic_records', 'grade', { type: DataTypes.STRING(30), allowNull: true });
}
