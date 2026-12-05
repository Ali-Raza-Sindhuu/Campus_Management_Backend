import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns, fk, idColumn, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;
  await addColumns(queryInterface, 'admission_deferrals', {
    expires_at: { type: DataTypes.DATE, allowNull: true },
  });

  if (!(await queryInterface.tableExists('admission_scholarship_entitlements'))) {
    await queryInterface.createTable('admission_scholarship_entitlements', {
      id: idColumn,
      application_id: fk('admission_applications', false, 'CASCADE'),
      award_id: fk('scholarship_awards', false, 'CASCADE'),
      scheme_id: fk('scholarship_schemes', false, 'RESTRICT'),
      benefit_type: {
        type: DataTypes.ENUM('PERCENT', 'FIXED_AMOUNT', 'FULL'),
        allowNull: false,
      },
      benefit_percent: { type: DataTypes.DECIMAL(5, 2), allowNull: true },
      benefit_amount: { type: DataTypes.DECIMAL(14, 2), allowNull: true },
      currency: { type: DataTypes.CHAR(3), allowNull: false, defaultValue: 'PKR' },
      status: {
        type: DataTypes.ENUM('ACTIVE', 'EXPIRED', 'CARRIED', 'REVOKED'),
        allowNull: false,
        defaultValue: 'ACTIVE',
      },
      sis_scholarship_record_id: uint(true),
      carried_at: { type: DataTypes.DATE, allowNull: true },
      created_by: fk('users', true, 'SET NULL'),
      created_at: { type: DataTypes.DATE, allowNull: false },
      updated_at: { type: DataTypes.DATE, allowNull: false },
    });
    await queryInterface.addIndex(
      'admission_scholarship_entitlements',
      ['application_id', 'status'],
      { name: 'idx_admission_entitlement_application_status' },
    );
    await queryInterface.addIndex(
      'admission_scholarship_entitlements',
      ['application_id', 'award_id'],
      { name: 'uq_admission_entitlement_application_award', unique: true },
    );
  }

  for (const code of [
    'admission.enrollment_fee.view',
    'admission.enrollment_fee.preview',
    'admission.enrollment_fee.create',
    'admission.deferment.view',
    'admission.deferment.request',
    'admission.deferment.approve',
    'admission.deferment.reject',
  ]) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name: code } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
         FROM roles role JOIN system_permissions permission ON permission.code = :code
        WHERE role.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER')`,
      { replacements: { code } },
    );
  }
}

export async function down(): Promise<void> {
  // Forward-only: admission entitlements and approved deferral expiry are retained.
}
