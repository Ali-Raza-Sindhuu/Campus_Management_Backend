import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { staffLogin, staffMe, staffChangePassword, staffLogout, staffLoginRateLimit } from '../../access/controllers/staffAuthController.js';
import { passwordChangeRateLimit } from '../../../auth/accounts/controllers/authController.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  getSettings, patchSettings,
  getPermissions, getRoles, getRolePerms, putRolePerms, postUserRole,
  getOrgTreeHandler, listOffices, createOffice, getOffice, patchOffice,
  listGrades, createGrade, patchGrade,
  listDesignations, createDesignation, patchDesignation,
  listPositions, createPosition, getPosition, patchPosition,
  listNumberFormats, createNumberFormat, patchNumberFormat, publishNumberFormat, previewNumberFormat,
  listRegistry, voidNumber,
  listEmployeeTypes, createEmployeeType, patchEmployeeType,
} from '../controllers/foundationController.js';

const router = Router();

// Staff authentication
router.post('/staff/login', staffLoginRateLimit, staffLogin);
router.post('/staff/auth/login', staffLoginRateLimit, staffLogin);
router.get('/staff/me', requireAuth, enforcePasswordChange, staffMe);
router.get('/staff/auth/me', requireAuth, enforcePasswordChange, staffMe);
router.post('/staff/change-password', requireAuth, passwordChangeRateLimit, staffChangePassword);
router.post('/staff/auth/change-password', requireAuth, passwordChangeRateLimit, staffChangePassword);
router.post('/staff/logout', requireAuth, staffLogout);
router.post('/staff/auth/logout', requireAuth, staffLogout);

// Settings
router.get('/admin/hr/settings', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), getSettings);
router.patch('/admin/hr/settings', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), patchSettings);

// Access management
router.get('/admin/hr/access/permissions', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), getPermissions);
router.get('/admin/hr/access/roles', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), getRoles);
router.get('/admin/hr/access/roles/:id/permissions', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), getRolePerms);
router.put('/admin/hr/access/roles/:id/permissions', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), putRolePerms);
router.post('/admin/hr/access/users/:userId/role', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), postUserRole);

// Org tree
router.get('/admin/hr/org/tree', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), getOrgTreeHandler);

// Offices
router.get('/admin/hr/org/offices', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), listOffices);
router.post('/admin/hr/org/offices', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), createOffice);
router.get('/admin/hr/org/offices/:id', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), getOffice);
router.patch('/admin/hr/org/offices/:id', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), patchOffice);

// Grades
router.get('/admin/hr/org/grades', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), listGrades);
router.post('/admin/hr/org/grades', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), createGrade);
router.patch('/admin/hr/org/grades/:id', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), patchGrade);

// Designations
router.get('/admin/hr/org/designations', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), listDesignations);
router.post('/admin/hr/org/designations', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), createDesignation);
router.patch('/admin/hr/org/designations/:id', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), patchDesignation);

router.get('/admin/hr/employee-types', requireAuth, enforcePasswordChange, requirePermission('hr.employee.view'), listEmployeeTypes);
router.post('/admin/hr/employee-types', requireAuth, enforcePasswordChange, requirePermission('hr.employee.create'), createEmployeeType);
router.patch('/admin/hr/employee-types/:id', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), patchEmployeeType);

// Positions
router.get('/admin/hr/org/positions', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), listPositions);
router.post('/admin/hr/org/positions', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), createPosition);
router.get('/admin/hr/org/positions/:id', requireAuth, enforcePasswordChange, requirePermission('hr.org.read'), getPosition);
router.patch('/admin/hr/org/positions/:id', requireAuth, enforcePasswordChange, requirePermission('hr.org.manage'), patchPosition);

// Employee number formats
router.get('/admin/hr/config/employee-number-formats', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listNumberFormats);
router.post('/admin/hr/config/employee-number-formats', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), createNumberFormat);
router.patch('/admin/hr/config/employee-number-formats/:id', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), patchNumberFormat);
router.post('/admin/hr/config/employee-number-formats/:id/publish', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), publishNumberFormat);
router.post('/admin/hr/config/employee-number-formats/preview', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), previewNumberFormat);

// Employee number registry
router.get('/admin/hr/employee-numbers', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listRegistry);
router.post('/admin/hr/employee-numbers/:id/void', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), voidNumber);

export default router;
