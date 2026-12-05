import { DataTypes, type QueryInterface } from 'sequelize';
import { addColumns } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;
  await addColumns(queryInterface, 'admission_settings', {
    enrollment_undo_window_days: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, defaultValue: 7 },
    section_allocation_rule: {
      type: DataTypes.ENUM('FILL_IN_ORDER', 'BALANCE'),
      allowNull: false,
      defaultValue: 'FILL_IN_ORDER',
    },
  });

  await addColumns(queryInterface, 'admission_enrollments', {
    undo_window_expires_at: { type: DataTypes.DATE, allowNull: true },
  });

  for (const code of [
    'admission.enrollment.view',
    'admission.enrollment.enroll',
    'admission.enrollment.undo',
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
  // Forward-only: enrollment undo metadata and allocation policy are retained.
}
