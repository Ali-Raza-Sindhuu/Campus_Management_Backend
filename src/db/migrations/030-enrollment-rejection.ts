import { DataTypes, type QueryInterface } from 'sequelize';

const enrollmentStatus = DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PROVISIONING_FAILED', 'PENDING_ACTIVATION', 'PROVISIONED');

export async function up(query: QueryInterface): Promise<void> {
  if (!(await query.tableExists('admission_enrollments'))) return;

  const columns = await query.describeTable('admission_enrollments');
  if (!columns.rejection_reason) await query.addColumn('admission_enrollments', 'rejection_reason', { type: DataTypes.STRING(1000), allowNull: true });
  if (!columns.rejected_by) await query.addColumn('admission_enrollments', 'rejected_by', { type: DataTypes.INTEGER.UNSIGNED, allowNull: true, references: { model: 'users', key: 'id' }, onDelete: 'SET NULL', onUpdate: 'CASCADE' });
  if (!columns.rejected_at) await query.addColumn('admission_enrollments', 'rejected_at', { type: DataTypes.DATE, allowNull: true });
  if (columns.status) await query.changeColumn('admission_enrollments', 'status', { type: enrollmentStatus, allowNull: false, defaultValue: 'PENDING_APPROVAL' });
}

export async function down(query: QueryInterface): Promise<void> {
  if (!(await query.tableExists('admission_enrollments'))) return;

  const columns = await query.describeTable('admission_enrollments');
  if (columns.rejected_at) await query.removeColumn('admission_enrollments', 'rejected_at');
  if (columns.rejected_by) await query.removeColumn('admission_enrollments', 'rejected_by');
  if (columns.rejection_reason) await query.removeColumn('admission_enrollments', 'rejection_reason');
  if (columns.status) await query.changeColumn('admission_enrollments', 'status', { type: DataTypes.ENUM('PENDING_APPROVAL', 'APPROVED', 'PROVISIONING_FAILED', 'PENDING_ACTIVATION', 'PROVISIONED'), allowNull: false, defaultValue: 'PENDING_APPROVAL' });
}
