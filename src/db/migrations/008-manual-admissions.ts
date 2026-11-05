import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('admission_applications', 'student_user_id', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true });
  await queryInterface.changeColumn('admission_applications', 'application_source', { type: DataTypes.ENUM('ONLINE', 'MANUAL'), allowNull: false, defaultValue: 'ONLINE' });
  for (const column of [
    ['applicant_profile', { type: DataTypes.JSON, allowNull: true }],
    ['applicant_guardian', { type: DataTypes.JSON, allowNull: true }],
    ['created_by', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }],
    ['updated_by', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true }],
  ] as const) {
    const description = await queryInterface.describeTable('admission_applications');
    if (!description[column[0]]) await queryInterface.addColumn('admission_applications', column[0], column[1]);
  }
}
