import { DataTypes, type QueryInterface } from 'sequelize';

const actor = { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' };
export async function up(query: QueryInterface): Promise<void> {
  if (await query.tableExists('admission_enrollments')) {
    const columns = await query.describeTable('admission_enrollments');
    if (!columns.enrollment_number) await query.addColumn('admission_enrollments', 'enrollment_number', { type: DataTypes.STRING(50), allowNull: true, unique: true });
    if (!columns.provisioning_error) await query.addColumn('admission_enrollments', 'provisioning_error', { type: DataTypes.STRING(500), allowNull: true });
    if (!columns.provisioned_at) await query.addColumn('admission_enrollments', 'provisioned_at', { type: DataTypes.DATE, allowNull: true });
    if (columns.status) await query.changeColumn('admission_enrollments', 'status', { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED', 'PROVISIONING_FAILED', 'PENDING_ACTIVATION', 'PROVISIONED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' });
  }
  if (!(await query.tableExists('admission_document_review_history'))) {
    await query.createTable('admission_document_review_history', { id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, document_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'application_documents', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, previous_status: { type: DataTypes.STRING(40), allowNull: true }, new_status: { type: DataTypes.STRING(40), allowNull: false }, remarks: { type: DataTypes.TEXT, allowNull: true }, changed_by: actor, changed_at: { type: DataTypes.DATE, allowNull: false } });
    await query.addIndex('admission_document_review_history', ['document_id', 'changed_at'], { name: 'idx_admission_document_review_history' });
  }
  if (!(await query.tableExists('admission_payment_verification_history'))) {
    await query.createTable('admission_payment_verification_history', { id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, payment_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'payments', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, previous_status: { type: DataTypes.STRING(40), allowNull: true }, new_status: { type: DataTypes.STRING(40), allowNull: false }, remarks: { type: DataTypes.TEXT, allowNull: true }, changed_by: actor, changed_at: { type: DataTypes.DATE, allowNull: false } });
    await query.addIndex('admission_payment_verification_history', ['payment_id', 'changed_at'], { name: 'idx_admission_payment_verification_history' });
  }
  if (!(await query.tableExists('student_account_provisioning_history'))) {
    await query.createTable('student_account_provisioning_history', { id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, enrollment_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_enrollments', key: 'id' }, onDelete: 'RESTRICT', onUpdate: 'CASCADE' }, event: { type: DataTypes.STRING(40), allowNull: false }, details: { type: DataTypes.TEXT, allowNull: true }, changed_by: actor, changed_at: { type: DataTypes.DATE, allowNull: false } });
    await query.addIndex('student_account_provisioning_history', ['enrollment_id', 'changed_at'], { name: 'idx_student_account_provisioning_history' });
  }
  if (!(await query.tableExists('admission_bank_settings'))) {
    await query.createTable('admission_bank_settings', { id: { type: DataTypes.TINYINT.UNSIGNED, primaryKey: true }, bank_name: { type: DataTypes.STRING(150), allowNull: false }, account_title: { type: DataTypes.STRING(180), allowNull: false }, account_number: { type: DataTypes.STRING(80), allowNull: false }, iban: { type: DataTypes.STRING(50), allowNull: true }, instructions: { type: DataTypes.TEXT, allowNull: false }, updated_by: actor, created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } });
  }
}

export async function down(query: QueryInterface): Promise<void> {
  await query.dropTable('admission_bank_settings');
  await query.dropTable('student_account_provisioning_history');
  await query.dropTable('admission_payment_verification_history');
  await query.dropTable('admission_document_review_history');
  if (await query.tableExists('admission_enrollments')) {
    await query.removeColumn('admission_enrollments', 'provisioned_at');
    await query.removeColumn('admission_enrollments', 'provisioning_error');
    await query.removeColumn('admission_enrollments', 'enrollment_number');
    await query.changeColumn('admission_enrollments', 'status', { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' });
  }
}
