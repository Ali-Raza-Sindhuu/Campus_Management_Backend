import { QueryTypes, type QueryInterface } from 'sequelize';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.sequelize.query(
    `INSERT IGNORE INTO roles (name, created_at, updated_at)
     VALUES ('FINANCE_OFFICER', NOW(), NOW())`,
    { type: QueryTypes.INSERT },
  );

  const permissions = [
    ['finance.read', 'Read student finance ledgers, challans, payments and reports'],
    ['finance.manage', 'Manage fee structures, assessments, challans, counter payments and bank imports'],
    ['finance.approve', 'Approve waivers, refunds and ledger reversals (maker-checker)'],
    ['finance.settings', 'Manage finance settings and fine policies'],
  ] as const;

  for (const [code, name] of permissions) {
    await queryInterface.sequelize.query(
      'INSERT IGNORE INTO system_permissions (code, name, description, created_at, updated_at) VALUES (:code, :name, NULL, NOW(), NOW())',
      { replacements: { code, name }, type: QueryTypes.INSERT },
    );
    await queryInterface.sequelize.query(
      `INSERT IGNORE INTO role_permissions (role_id, permission_id, created_at, updated_at)
       SELECT r.id, p.id, NOW(), NOW()
       FROM roles r
       JOIN system_permissions p ON p.code = :code
       WHERE r.name IN ('SUPER_ADMIN', 'ADMIN', 'FINANCE_OFFICER')`,
      { replacements: { code }, type: QueryTypes.INSERT },
    );
  }
}

export async function down(): Promise<void> {
  // Permissions and roles are reference data.
}
