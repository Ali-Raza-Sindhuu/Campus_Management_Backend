import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const description = await queryInterface.describeTable('admission_applications');
  if (!description.admission_account_id) {
    await queryInterface.addColumn('admission_applications', 'admission_account_id', {
      type: DataTypes.INTEGER.UNSIGNED,
      allowNull: true,
      references: { model: 'admission_accounts', key: 'id' },
      onDelete: 'CASCADE',
    });
  }
  await queryInterface.sequelize.query(`
    UPDATE admission_applications a
    INNER JOIN admission_accounts aa ON aa.user_id = a.student_user_id
    SET a.admission_account_id = aa.id
    WHERE a.application_source = 'ONLINE' AND a.admission_account_id IS NULL
  `);
  const indexes = await queryInterface.showIndex('admission_applications') as Array<{ name?: string }>;
  if (!indexes.some((index) => index.name === 'uq_app_admission_account_session_program')) {
    await queryInterface.addIndex('admission_applications', ['admission_account_id', 'admission_session_id', 'program_admission_session_id'], {
      name: 'uq_app_admission_account_session_program', unique: true,
    });
  }
}
