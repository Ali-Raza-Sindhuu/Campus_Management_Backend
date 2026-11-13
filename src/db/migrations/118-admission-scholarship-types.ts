import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';

const categories = ['MERIT', 'MERIT_BASED', 'ALUMNI', 'NEED_BASED', 'ORPHAN', 'HAFIZ_QURAN', 'KINSHIP', 'EMPLOYEE_WARD', 'ARMED_FORCES_WARD', 'SPORTS', 'DISABLED', 'GENDER_TARGETED', 'EXTERNAL', 'INTERNATIONAL', 'OTHER'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('scholarship_schemes', 'category', { type: DataTypes.ENUM(...categories), allowNull: false });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('scholarship_schemes', 'category', { type: DataTypes.ENUM('MERIT', 'NEED_BASED', 'ORPHAN', 'HAFIZ_QURAN', 'KINSHIP', 'EMPLOYEE_WARD', 'ARMED_FORCES_WARD', 'SPORTS', 'DISABLED', 'GENDER_TARGETED', 'EXTERNAL', 'INTERNATIONAL', 'OTHER'), allowNull: false });
}
