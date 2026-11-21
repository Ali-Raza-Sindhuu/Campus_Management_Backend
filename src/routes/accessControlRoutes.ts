import { Router } from 'express';
import { auditLog, createGroup, createUser, groups, groupPermissions, myPermissions, patchGroup, resetUserPassword, rolePermissions, roles, updateGroupPermissions, updateRolePermissions, updateUserGroups, updateUserStatus, users } from '../controllers/accessControlController.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';

const router = Router();
const accessControlAdmin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];

router.get('/admin/access-control/roles', ...accessControlAdmin, roles);
router.get('/admin/access-control/roles/:role/permissions', ...accessControlAdmin, rolePermissions);
router.put('/admin/access-control/roles/:role/permissions', ...accessControlAdmin, updateRolePermissions);
router.get('/admin/access-control/me/permissions', requireAuth, myPermissions);
router.get('/admin/access-control/groups', ...accessControlAdmin, groups);
router.post('/admin/access-control/groups', ...accessControlAdmin, createGroup);
router.patch('/admin/access-control/groups/:id', ...accessControlAdmin, patchGroup);
router.get('/admin/access-control/groups/:id/permissions', ...accessControlAdmin, groupPermissions);
router.put('/admin/access-control/groups/:id/permissions', ...accessControlAdmin, updateGroupPermissions);
router.get('/admin/access-control/users', ...accessControlAdmin, users);
router.post('/admin/access-control/users', ...accessControlAdmin, createUser);
router.patch('/admin/access-control/users/:id/groups', ...accessControlAdmin, updateUserGroups);
router.patch('/admin/access-control/users/:id/status', ...accessControlAdmin, updateUserStatus);
router.post('/admin/access-control/users/:id/reset-password', ...accessControlAdmin, resetUserPassword);
router.get('/admin/access-control/audit-log', ...accessControlAdmin, auditLog);

export default router;
