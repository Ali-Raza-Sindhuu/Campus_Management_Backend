import type { QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const { sequelize } = queryInterface;
  for (const code of ['admission.report.view', 'admission.report.export', 'admission.dashboard.view']) {
    await sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name: code } },
    );
    await sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT role.id, permission.id, NOW(), NOW()
         FROM roles role JOIN system_permissions permission ON permission.code=:code
        WHERE role.name IN ('SUPER_ADMIN','ADMIN','ADMISSION_MANAGER','ADMISSION_OFFICER','REPORT_VIEWER')`,
      { replacements: { code } },
    );
  }
  await sequelize.query("ALTER TABLE admission_applications ADD INDEX idx_admission_report_cycle_status (admission_session_id, application_status, created_at)").catch(() => undefined);
  await sequelize.query("ALTER TABLE admission_applications ADD INDEX idx_admission_report_source (application_source, admission_session_id, created_at)").catch(() => undefined);
  await sequelize.query("ALTER TABLE admission_offers ADD INDEX idx_admission_offer_report_status (status, valid_until, program_admission_session_id)").catch(() => undefined);
  await sequelize.query("ALTER TABLE fee_payments ADD INDEX idx_admission_fee_report_payment (application_id,status,paid_at,method)").catch(() => undefined);
}

export async function down(): Promise<void> {
  // Forward-only report indexes and permissions.
}
