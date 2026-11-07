import { DataTypes, type QueryInterface } from 'sequelize';

export async function up(query: QueryInterface): Promise<void> {
  const columns = await query.describeTable('program_admission_sessions');
  if (!columns.admission_mode) await query.addColumn('program_admission_sessions', 'admission_mode', { type: DataTypes.ENUM('TEST_BASED', 'DIRECT_ADMISSION'), allowNull: false, defaultValue: 'DIRECT_ADMISSION' });
  if (!columns.payment_timing) await query.addColumn('program_admission_sessions', 'payment_timing', { type: DataTypes.ENUM('BEFORE_SUBMISSION', 'AFTER_SUBMISSION'), allowNull: false, defaultValue: 'AFTER_SUBMISSION' });
}

export async function down(query: QueryInterface): Promise<void> {
  const columns = await query.describeTable('program_admission_sessions');
  if (columns.payment_timing) await query.removeColumn('program_admission_sessions', 'payment_timing');
  if (columns.admission_mode) await query.removeColumn('program_admission_sessions', 'admission_mode');
}
