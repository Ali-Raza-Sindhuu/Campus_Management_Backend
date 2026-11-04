import { DataTypes, type QueryInterface } from 'sequelize';

const timestamps = { created_at: { type: DataTypes.DATE, allowNull: false }, updated_at: { type: DataTypes.DATE, allowNull: false } };
async function addIndexIfMissing(queryInterface: QueryInterface, tableName: string, fields: string[], unique = false, name?: string): Promise<void> {
  const indexes = await queryInterface.showIndex(tableName) as Array<{ unique?: boolean; fields: Array<{ attribute: string }> }>;
  if (indexes.some((index) => Boolean(index.unique) === unique && index.fields.map((field) => field.attribute).join(',') === fields.join(','))) return;
  await queryInterface.addIndex(tableName, fields, { unique, ...(name ? { name } : {}) });
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  if (!(await queryInterface.tableExists('student_guardians'))) await queryInterface.createTable('student_guardians', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'CASCADE' }, guardian_name: { type: DataTypes.STRING(150), allowNull: false }, relationship: { type: DataTypes.STRING(60), allowNull: false }, phone: { type: DataTypes.STRING(30), allowNull: false }, occupation: DataTypes.STRING(100), address: DataTypes.TEXT, ...timestamps,
  });
  if (!(await queryInterface.tableExists('admission_applications'))) await queryInterface.createTable('admission_applications', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_number: { type: DataTypes.STRING(40), allowNull: true, unique: true }, student_user_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'users', key: 'id' }, onDelete: 'RESTRICT' }, admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_sessions', key: 'id' }, onDelete: 'RESTRICT' }, program_admission_session_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'program_admission_sessions', key: 'id' }, onDelete: 'RESTRICT' }, application_source: { type: DataTypes.ENUM('ONLINE'), defaultValue: 'ONLINE' }, application_status: { type: DataTypes.ENUM('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'VERIFIED', 'ELIGIBLE', 'INELIGIBLE', 'ACCEPTED', 'REJECTED', 'WAITLISTED', 'WITHDRAWN', 'ENROLLED'), defaultValue: 'DRAFT' }, payment_status: { type: DataTypes.ENUM('UNPAID', 'PENDING_VERIFICATION', 'PAID', 'FAILED', 'REFUNDED', 'WAIVED'), defaultValue: 'UNPAID' }, submitted_at: DataTypes.DATE, ...timestamps,
  });
  if (!(await queryInterface.tableExists('academic_records'))) await queryInterface.createTable('academic_records', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE' }, qualification_level: { type: DataTypes.STRING(40), allowNull: false }, institution_name: { type: DataTypes.STRING(180), allowNull: false }, board: DataTypes.STRING(120), passing_year: DataTypes.INTEGER, obtained_marks: DataTypes.INTEGER, total_marks: DataTypes.INTEGER, percentage: DataTypes.DECIMAL(5, 2), subject_group: DataTypes.STRING(100), ...timestamps,
  });
  if (!(await queryInterface.tableExists('application_documents'))) await queryInterface.createTable('application_documents', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE' }, document_type: { type: DataTypes.STRING(80), allowNull: false }, file_path: { type: DataTypes.STRING(500), allowNull: false }, original_filename: { type: DataTypes.STRING(255), allowNull: false }, mime_type: { type: DataTypes.STRING(100), allowNull: false }, file_size: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false }, verification_status: { type: DataTypes.ENUM('PENDING', 'VERIFIED', 'REJECTED', 'CORRECTION_REQUIRED'), defaultValue: 'PENDING' }, verification_remarks: DataTypes.TEXT, uploaded_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW }, verified_at: DataTypes.DATE, ...timestamps,
  });
  if (!(await queryInterface.tableExists('admission_fee_vouchers'))) await queryInterface.createTable('admission_fee_vouchers', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, unique: true, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE' }, voucher_number: { type: DataTypes.STRING(50), allowNull: false, unique: true }, amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, issue_date: { type: DataTypes.DATEONLY, allowNull: false }, due_date: { type: DataTypes.DATEONLY, allowNull: false }, status: { type: DataTypes.ENUM('UNPAID', 'PENDING_VERIFICATION', 'PAID', 'EXPIRED', 'WAIVED'), defaultValue: 'UNPAID' }, ...timestamps,
  });
  if (!(await queryInterface.tableExists('payments'))) await queryInterface.createTable('payments', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'RESTRICT' }, voucher_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_fee_vouchers', key: 'id' }, onDelete: 'RESTRICT' }, amount: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, payment_method: { type: DataTypes.STRING(40), allowNull: false }, transaction_reference: { type: DataTypes.STRING(120), unique: true }, payment_status: { type: DataTypes.ENUM('PENDING_VERIFICATION', 'PAID', 'FAILED', 'REFUNDED'), defaultValue: 'PENDING_VERIFICATION' }, payment_date: DataTypes.DATE, verified_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' }, verified_at: DataTypes.DATE, ...timestamps,
  });
  if (!(await queryInterface.tableExists('admission_status_history'))) await queryInterface.createTable('admission_status_history', {
    id: { type: DataTypes.INTEGER.UNSIGNED, autoIncrement: true, primaryKey: true }, application_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'admission_applications', key: 'id' }, onDelete: 'CASCADE' }, previous_status: DataTypes.STRING(40), new_status: { type: DataTypes.STRING(40), allowNull: false }, remarks: DataTypes.TEXT, changed_by: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL' }, changed_at: { type: DataTypes.DATE, defaultValue: DataTypes.NOW },
  });
  await addIndexIfMissing(queryInterface, 'student_guardians', ['student_user_id']);
  await addIndexIfMissing(queryInterface, 'admission_applications', ['student_user_id', 'admission_session_id', 'program_admission_session_id'], true, 'uq_app_student_session_program');
  await addIndexIfMissing(queryInterface, 'admission_applications', ['application_status', 'payment_status']);
  await addIndexIfMissing(queryInterface, 'academic_records', ['application_id']);
  await addIndexIfMissing(queryInterface, 'application_documents', ['application_id']);
  await addIndexIfMissing(queryInterface, 'payments', ['application_id']);
  await addIndexIfMissing(queryInterface, 'payments', ['voucher_id']);
  await addIndexIfMissing(queryInterface, 'admission_status_history', ['application_id']);
}
