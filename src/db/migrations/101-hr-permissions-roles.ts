import type { QueryInterface } from 'sequelize';
import { QueryTypes } from 'sequelize';
import { HR_PERMISSION_CODES, ROLE_PERMISSIONS } from '../../constants/hrPermissions.js';
import { seedPermissions } from '../../services/hr/permissionSeeding.js';

/** Seeds the HR permission codes, the HR roles and their default permissions. The ADMIN role (if it exists) gets everything except access management. */
export async function up(queryInterface: QueryInterface): Promise<void> {
  const map: Record<string, readonly string[]> = { ...ROLE_PERMISSIONS };
  const [admin] = await queryInterface.sequelize.query<{ id: number }>("SELECT id FROM roles WHERE name = 'ADMIN'", { type: QueryTypes.SELECT });
  if (admin) map.ADMIN = HR_PERMISSION_CODES.filter((code) => code !== 'hr.access.manage');
  await seedPermissions(queryInterface, HR_PERMISSION_CODES, map);
}
export async function down(queryInterface: QueryInterface): Promise<void> { void queryInterface; /* permissions and roles may be referenced by users; left in place */ }
