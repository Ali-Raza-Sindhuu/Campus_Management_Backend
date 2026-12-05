import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, idColumn } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;

  await queryInterface.changeColumn('fee_challans', 'challan_type', {
    type: DataTypes.ENUM(
      'APPLICATION_FEE',
      'SEAT_CONFIRMATION',
      'ENROLLMENT',
      'INSTALLMENT',
      'ADJUSTMENT',
      'LATE_FEE',
      'OTHER',
    ),
    allowNull: false,
    defaultValue: 'OTHER',
  });

  await addColumns(queryInterface, 'fee_payments', {
    gateway_transaction_id: { type: DataTypes.STRING(150), allowNull: true },
    reconciliation_status: {
      type: DataTypes.ENUM('PENDING', 'MATCHED', 'MISMATCHED'),
      allowNull: false,
      defaultValue: 'PENDING',
    },
    reconciliation_reference: { type: DataTypes.STRING(150), allowNull: true },
  });
  const paymentIndexes = await queryInterface.showIndex('fee_payments') as Array<{ name: string }>;
  if (!paymentIndexes.some((index) => index.name === 'uq_fee_payment_gateway_transaction')) {
    await queryInterface.addIndex('fee_payments', ['gateway_transaction_id'], {
      name: 'uq_fee_payment_gateway_transaction',
      unique: true,
    });
  }

  await addColumns(queryInterface, 'admission_settings', {
    seat_confirmation_fee: { type: DataTypes.DECIMAL(14, 2), allowNull: false, defaultValue: 0 },
    seat_confirmation_currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
  });

  if (!(await queryInterface.tableExists('admission_gateway_events'))) {
    await queryInterface.createTable('admission_gateway_events', {
      id: idColumn,
      application_id: fk('admission_applications', true, 'SET NULL'),
      challan_id: fk('fee_challans', true, 'SET NULL'),
      gateway_transaction_id: { type: DataTypes.STRING(150), allowNull: false, unique: true },
      gateway_reference: { type: DataTypes.STRING(150), allowNull: true },
      challan_number: { type: DataTypes.STRING(50), allowNull: true },
      status: {
        type: DataTypes.ENUM('PENDING_CHALLAN', 'SUCCEEDED', 'FAILED', 'LATE_AFTER_EXPIRY'),
        allowNull: false,
        defaultValue: 'PENDING_CHALLAN',
      },
      amount: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
      currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
      payload: { type: DataTypes.JSON, allowNull: true },
      processed_at: { type: DataTypes.DATE, allowNull: true },
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
  }

  for (const code of [
    'admission.payment.view',
    'admission.payment.mark_paid',
    'admission.payment.reconcile',
    'admission.challan.view',
    'admission.challan.generate',
    'admission.challan.regenerate',
    'admission.challan.cancel',
    'admission.challan.download',
    'admission.refund.view',
    'admission.refund.request',
    'admission.refund.approve',
    'admission.refund.reject',
    'admission.refund.process',
  ]) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name: code } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
         FROM roles role JOIN system_permissions permission ON permission.code = :code
        WHERE role.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER','CASHIER')`,
      { replacements: { code } },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only: payment and gateway history must not be destroyed.
}
