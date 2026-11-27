import { Router, type NextFunction, type Request, type Response } from 'express';
import { auditLog, createGroup, createUser, groups, groupPermissions, myPermissions, patchGroup, resetUserPassword, rolePermissions, roles, updateGroupPermissions, updateRolePermissions, updateUserGroups, updateUserStatus, users } from '../controllers/accessControlController.js';
import type { PagePermissionAction } from '../constants/accessControl.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';
import { getUserGroupPagePermissions } from '../services/accessControlService.js';

const router = Router();
const accessControlAdmin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];

function requirePagePermission(path: string, action: PagePermissionAction) {
  return async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    if (request.authenticatedRole?.name === 'SUPER_ADMIN') {
      next();
      return;
    }

    const permissions = await getUserGroupPagePermissions(request.authenticatedUser!.id);
    if (!permissions[path]?.[action]) {
      response.status(403).json({ success: false, message: 'Access denied for this admin page.', errors: [], code: 'FORBIDDEN' });
      return;
    }

    next();
  };
}

router.get('/admin/access-control/roles', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'view'), roles);
router.get('/admin/access-control/roles/:role/permissions', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'view'), rolePermissions);
router.put('/admin/access-control/roles/:role/permissions', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'edit'), updateRolePermissions);
router.get('/admin/access-control/me/permissions', requireAuth, myPermissions);
router.get('/admin/access-control/groups', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'view'), groups);
router.post('/admin/access-control/groups', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'create'), createGroup);
router.patch('/admin/access-control/groups/:id', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'edit'), patchGroup);
router.get('/admin/access-control/groups/:id/permissions', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'view'), groupPermissions);
router.put('/admin/access-control/groups/:id/permissions', ...accessControlAdmin, requirePagePermission('/admin/access-control', 'edit'), updateGroupPermissions);
router.get('/admin/access-control/users', ...accessControlAdmin, requirePagePermission('/admin/access-control/users', 'view'), users);
router.post('/admin/access-control/users', ...accessControlAdmin, requirePagePermission('/admin/access-control/users', 'create'), createUser);
router.patch('/admin/access-control/users/:id/groups', ...accessControlAdmin, requirePagePermission('/admin/access-control/users', 'edit'), updateUserGroups);
router.patch('/admin/access-control/users/:id/status', ...accessControlAdmin, requirePagePermission('/admin/access-control/users', 'edit'), updateUserStatus);
router.post('/admin/access-control/users/:id/reset-password', ...accessControlAdmin, requirePagePermission('/admin/access-control/users', 'edit'), resetUserPassword);
router.get('/admin/access-control/audit-log', ...accessControlAdmin, requirePagePermission('/admin/access-control/audit-log', 'view'), auditLog);

export default router;
