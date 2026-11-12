import type { QueryInterface } from 'sequelize';
import { up as hrFoundation, down as hrFoundationDown } from './migrations/100-hr-foundation.js';
import { up as hrPermissionsRoles, down as hrPermissionsRolesDown } from './migrations/101-hr-permissions-roles.js';

export const hrMigrations: Array<{ name: string; run: (queryInterface: QueryInterface) => Promise<void>; down?: (queryInterface: QueryInterface) => Promise<void> }> = [
  { name: '100-hr-foundation', run: hrFoundation, down: hrFoundationDown },
  { name: '101-hr-permissions-roles', run: hrPermissionsRoles, down: hrPermissionsRolesDown },
];
