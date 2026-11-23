import type { QueryInterface } from 'sequelize';
import { seedPermissions } from '../../services/hr/permissionSeeding.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await seedPermissions(queryInterface, [], {
    DEPARTMENT_HEAD: ['hr.recruitment.requisition.approve'],
  });
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  void queryInterface;
}
