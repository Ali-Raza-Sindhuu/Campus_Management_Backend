import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const table = await queryInterface.describeTable('students_user');
  if (!table.university_email) await queryInterface.addColumn('students_user', 'university_email', { type: DataTypes.STRING(190), allowNull: true, unique: true });
}
