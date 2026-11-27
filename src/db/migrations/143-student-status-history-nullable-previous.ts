import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('student_status_history', 'previous_status', {
    type: DataTypes.ENUM('ACTIVE', 'FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED'),
    allowNull: true,
    defaultValue: null,
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('student_status_history', 'previous_status', {
    type: DataTypes.ENUM('ACTIVE', 'FROZEN', 'ON_LEAVE', 'WITHDRAWN', 'DISMISSED', 'GRADUATED'),
    allowNull: false,
  });
}
