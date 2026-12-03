import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listAppointmentsHandler,
  createAppointmentHandler,
  approveAppointmentHandler,
  listContractsHandler,
  createContractHandler,
  listProbationsHandler,
  decideProbationHandler,
  listPromotionsHandler,
  createPromotionHandler,
  decidePromotionHandler,
  listContractTemplatesHandler,
  createContractTemplateHandler,
  patchContractTemplateHandler,
  listRoleAssignmentsHandler,
  createRoleAssignmentHandler,
  endRoleAssignmentHandler,
  listLettersHandler,
  getLetterHandler,
  endContractHandler,
} from '../controllers/appointmentController.js';

const router = Router();

// Appointments
router.get('/admin/hr/appointments', requireAuth, enforcePasswordChange, requirePermission('hr.appointment.read'), listAppointmentsHandler);
router.post('/admin/hr/appointments', requireAuth, enforcePasswordChange, requirePermission('hr.appointment.create'), createAppointmentHandler);
router.post('/admin/hr/appointments/:id/approve', requireAuth, enforcePasswordChange, requirePermission('hr.appointment.approve'), approveAppointmentHandler);

// Contracts
router.get('/admin/hr/appointments/:id/contracts', requireAuth, enforcePasswordChange, requirePermission('hr.contract.manage'), listContractsHandler);
router.post('/admin/hr/appointments/:id/contracts', requireAuth, enforcePasswordChange, requirePermission('hr.contract.manage'), createContractHandler);
router.patch('/admin/hr/contracts/:id/end', requireAuth, enforcePasswordChange, requirePermission('hr.contract.manage'), endContractHandler);
router.get('/admin/hr/contract-templates', requireAuth, enforcePasswordChange, requirePermission('hr.contract.manage'), listContractTemplatesHandler);
router.post('/admin/hr/contract-templates', requireAuth, enforcePasswordChange, requirePermission('hr.contract.manage'), createContractTemplateHandler);
router.patch('/admin/hr/contract-templates/:id', requireAuth, enforcePasswordChange, requirePermission('hr.contract.manage'), patchContractTemplateHandler);

// Probations
router.get('/admin/hr/probations', requireAuth, enforcePasswordChange, requirePermission('hr.appointment.read'), listProbationsHandler);
router.post('/admin/hr/probations/:id/decide', requireAuth, enforcePasswordChange, requirePermission('hr.appointment.approve'), decideProbationHandler);

router.get('/admin/hr/promotions', requireAuth, enforcePasswordChange, requirePermission('hr.promotion.request'), listPromotionsHandler);
router.post('/admin/hr/employees/:id/promotions', requireAuth, enforcePasswordChange, requirePermission('hr.promotion.request'), createPromotionHandler);
router.post('/admin/hr/promotions/:id/decision', requireAuth, enforcePasswordChange, requirePermission('hr.promotion.decide'), decidePromotionHandler);

// Role Assignments
router.get('/admin/hr/role-assignments', requireAuth, enforcePasswordChange, requirePermission('hr.roleassignment.manage'), listRoleAssignmentsHandler);
router.post('/admin/hr/role-assignments', requireAuth, enforcePasswordChange, requirePermission('hr.roleassignment.manage'), createRoleAssignmentHandler);
router.post('/admin/hr/role-assignments/:id/end', requireAuth, enforcePasswordChange, requirePermission('hr.roleassignment.manage'), endRoleAssignmentHandler);

// Letters
router.get('/admin/hr/employees/:id/letters', requireAuth, enforcePasswordChange, requirePermission('hr.document.read'), listLettersHandler);
router.get('/admin/hr/letters/:id', requireAuth, enforcePasswordChange, requirePermission('hr.document.read'), getLetterHandler);

export default router;
