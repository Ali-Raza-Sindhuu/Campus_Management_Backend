import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('applicant_auth_profiles'))) {
    await queryInterface.createTable('applicant_auth_profiles', {
      admission_account_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        primaryKey: true,
        references: { model: 'admission_accounts', key: 'id' },
        onDelete: 'CASCADE',
      },
      national_id_number: { type: DataTypes.STRING(30), allowNull: true, unique: true },
      profile_data: { type: DataTypes.JSON, allowNull: true },
      consent_accepted_at: { type: DataTypes.DATE, allowNull: false },
      email_verified_at: { type: DataTypes.DATE, allowNull: true },
      phone_verified_at: { type: DataTypes.DATE, allowNull: true },
      failed_login_attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      locked_until: { type: DataTypes.DATE, allowNull: true },
      deletion_requested_at: { type: DataTypes.DATE, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('applicant_auth_profiles', ['locked_until'], { name: 'idx_applicant_auth_locked_until' });
  }
  if (!(await queryInterface.tableExists('applicant_auth_sessions'))) {
    await queryInterface.createTable('applicant_auth_sessions', {
      id: { type: DataTypes.STRING(64), primaryKey: true },
      admission_account_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'admission_accounts', key: 'id' },
        onDelete: 'CASCADE',
      },
      expires_at: { type: DataTypes.DATE, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('applicant_auth_sessions', ['admission_account_id'], { name: 'idx_applicant_auth_session_account' });
    await queryInterface.addIndex('applicant_auth_sessions', ['expires_at'], { name: 'idx_applicant_auth_session_expiry' });
  }
  if (!(await queryInterface.tableExists('applicant_auth_otps'))) {
    await queryInterface.createTable('applicant_auth_otps', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      admission_account_id: {
        type: DataTypes.INTEGER.UNSIGNED,
        allowNull: false,
        references: { model: 'admission_accounts', key: 'id' },
        onDelete: 'CASCADE',
      },
      channel: { type: DataTypes.ENUM('EMAIL', 'PHONE'), allowNull: false },
      purpose: { type: DataTypes.ENUM('VERIFY', 'RESET_PASSWORD'), allowNull: false },
      code_hash: { type: DataTypes.STRING(64), allowNull: false },
      expires_at: { type: DataTypes.DATE, allowNull: false },
      attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      consumed_at: { type: DataTypes.DATE, allowNull: true },
      last_sent_at: { type: DataTypes.DATE, allowNull: false },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('applicant_auth_otps', ['admission_account_id', 'channel', 'purpose', 'consumed_at'], { name: 'idx_applicant_auth_otp_lookup' });
  }
  if (!(await queryInterface.tableExists('applicant_message_outbox'))) {
    await queryInterface.createTable('applicant_message_outbox', {
      id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true },
      event_key: { type: DataTypes.STRING(160), allowNull: false, unique: true },
      channel: { type: DataTypes.ENUM('SMS'), allowNull: false },
      recipient: { type: DataTypes.STRING(190), allowNull: false },
      body: { type: DataTypes.TEXT, allowNull: false },
      status: { type: DataTypes.ENUM('PENDING', 'SENT', 'FAILED'), allowNull: false, defaultValue: 'PENDING' },
      attempts: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      last_error: { type: DataTypes.STRING(1000), allowNull: true },
      next_attempt_at: { type: DataTypes.DATE, allowNull: false },
      sent_at: { type: DataTypes.DATE, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex('applicant_message_outbox', ['status', 'next_attempt_at'], { name: 'idx_applicant_message_outbox_delivery' });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.dropTable('applicant_message_outbox');
  await queryInterface.dropTable('applicant_auth_otps');
  await queryInterface.dropTable('applicant_auth_sessions');
  await queryInterface.dropTable('applicant_auth_profiles');
}
