import { Router } from 'express';
import multer from 'multer';
import { config } from '../../../../config/env.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listEmployeesHandler,
  createEmployeeHandler,
  getEmployeeHandler,
  patchEmployeeHandler,
  postStatusHandler,
  getStatusHistoryHandler,
  getChangeLogHandler,
  putAddressesHandler,
  listAddressesHandler,
  listEmergencyContactsHandler,
  createEmergencyContactHandler,
  deleteEmergencyContactHandler,
  listDependantsHandler,
  createDependantHandler,
  deleteDependantHandler,
  listBankAccountsHandler,
  createBankAccountHandler,
  listDocumentsHandler,
  uploadEmployeeDocumentHandler,
  downloadEmployeeDocumentHandler,
  verifyDocumentHandler,
  listExpiringDocumentsHandler,
  getForeignDetailsHandler,
  putForeignDetailsHandler,
  listConditionsHandler,
  patchConditionHandler,
  getBlockersHandler,
  provisionAccountHandler,
  resetPasswordHandler,
  deactivateAccountHandler,
  rehireEmployeeHandler,
  createTeacherAccountHandler,
  teacherAccountStatusHandler,
  lookupEmployeesHandler,
  archiveEmployeeHandler,
  reportingLineHandler,
} from '../controllers/employeeController.js';

const router = Router();
const hrDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxFileSize, files: 1 },
  fileFilter: (_request, file, callback) => callback(null, ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});

// Employee Core CRUD
router.get('/admin/hr/employees', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listEmployeesHandler);
router.post('/admin/hr/employees', requireAuth, enforcePasswordChange, requirePermission('hr.employee.create'), createEmployeeHandler);
router.get('/admin/hr/employees/lookup', requireAuth, enforcePasswordChange, requirePermission('hr.employee.view'), lookupEmployeesHandler);
router.get('/admin/hr/employees/:id', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), getEmployeeHandler);
router.patch('/admin/hr/employees/:id', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), patchEmployeeHandler);
router.post('/admin/hr/employees/:id/status', requireAuth, enforcePasswordChange, requirePermission('hr.employee.status'), postStatusHandler);
router.post('/admin/hr/employees/:id/archive', requireAuth, enforcePasswordChange, requirePermission('hr.employee.delete'), archiveEmployeeHandler);
router.get('/admin/hr/employees/:id/status-history', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), getStatusHistoryHandler);
router.get('/admin/hr/employees/:id/reporting-line', requireAuth, enforcePasswordChange, requirePermission('hr.employee.view'), reportingLineHandler);
router.get('/admin/hr/employees/:id/change-log', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), getChangeLogHandler);

// Addresses & Contacts
router.get('/admin/hr/employees/:id/addresses', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listAddressesHandler);
router.put('/admin/hr/employees/:id/addresses', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), putAddressesHandler);
router.get('/admin/hr/employees/:id/emergency-contacts', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listEmergencyContactsHandler);
router.post('/admin/hr/employees/:id/emergency-contacts', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), createEmergencyContactHandler);
router.delete('/admin/hr/employees/:id/emergency-contacts/:contactId', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), deleteEmergencyContactHandler);

// Dependants
router.get('/admin/hr/employees/:id/dependants', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listDependantsHandler);
router.post('/admin/hr/employees/:id/dependants', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), createDependantHandler);
router.delete('/admin/hr/employees/:id/dependants/:dependantId', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), deleteDependantHandler);

// Bank Accounts
router.get('/admin/hr/employees/:id/bank-accounts', requireAuth, enforcePasswordChange, requirePermission('hr.employee.bank.read'), listBankAccountsHandler);
router.post('/admin/hr/employees/:id/bank-accounts', requireAuth, enforcePasswordChange, requirePermission('hr.employee.bank.update'), createBankAccountHandler);

// Documents
router.get('/admin/hr/employees/:id/documents', requireAuth, enforcePasswordChange, requirePermission('hr.document.read'), listDocumentsHandler);
router.post('/admin/hr/employees/:id/documents', requireAuth, enforcePasswordChange, requirePermission('hr.document.manage'), hrDocumentUpload.single('file'), uploadEmployeeDocumentHandler);
router.get('/admin/hr/documents/:documentId/file', requireAuth, enforcePasswordChange, requirePermission('hr.document.read'), downloadEmployeeDocumentHandler);
router.post('/admin/hr/documents/:documentId/verify', requireAuth, enforcePasswordChange, requirePermission('hr.document.verify'), verifyDocumentHandler);
router.get('/admin/hr/documents/expiring', requireAuth, enforcePasswordChange, requirePermission('hr.document.read'), listExpiringDocumentsHandler);

// Foreign details & conditions
router.get('/admin/hr/employees/:id/foreign-details', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), getForeignDetailsHandler);
router.put('/admin/hr/employees/:id/foreign-details', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), putForeignDetailsHandler);
router.get('/admin/hr/employees/:id/conditions', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listConditionsHandler);
router.patch('/admin/hr/employee-conditions/:conditionId', requireAuth, enforcePasswordChange, requirePermission('hr.document.verify'), patchConditionHandler);
router.get('/admin/hr/employees/:id/blockers', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), getBlockersHandler);

// Accounts
router.post('/admin/hr/employees/:id/account', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), provisionAccountHandler);
router.post('/admin/hr/employees/:id/account/reset-password', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), resetPasswordHandler);
router.post('/admin/hr/employees/:id/account/deactivate', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), deactivateAccountHandler);
router.post('/admin/hr/employees/:employeeId/teacher-account', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), createTeacherAccountHandler);
router.patch('/admin/hr/employees/:employeeId/teacher-account/status', requireAuth, enforcePasswordChange, requirePermission('hr.access.manage'), teacherAccountStatusHandler);
router.post('/admin/hr/employees/:id/rehire', requireAuth, enforcePasswordChange, requirePermission('hr.employee.create'), rehireEmployeeHandler);

export default router;
