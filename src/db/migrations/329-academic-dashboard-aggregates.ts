import { QueryTypes, type QueryInterface } from 'sequelize';
export async function up(q: QueryInterface): Promise<void> {
  for (const [code, name] of [['academic.dashboard.view', 'View academic dashboard'] as const]) {
    await q.sequelize.query('INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())', { replacements: { code, name }, type: QueryTypes.INSERT });
    await q.sequelize.query("INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at) SELECT r.id, p.id, NOW(), NOW() FROM roles r JOIN system_permissions p ON p.code = :code WHERE r.name IN ('SUPER_ADMIN','ADMIN','ACADEMIC_MANAGER','ACADEMIC_OFFICER')", { replacements: { code }, type: QueryTypes.INSERT });
  }
  for (const [table, fields, name] of [
    ['student_course_registrations', ['semester_id', 'status'], 'idx_dashboard_reg_term_status'],
    ['academic_program_offerings', ['status', 'application_close_date'], 'idx_dashboard_offering_status_close'],
    ['academic_calendar_events', ['semester_id', 'starts_at'], 'idx_dashboard_calendar_term_start'],
    ['audit_logs', ['created_at'], 'idx_dashboard_audit_created'],
  ] as const) await q.addIndex(table, [...fields], { name }).catch(() => undefined);
}
export async function down(): Promise<void> { /* Forward-only deployment migration. */ }
