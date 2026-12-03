import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listComponentsHandler,
  createComponentHandler,
  listStructuresHandler,
  listStatutoryRulesHandler,
  createStatutoryRuleHandler,
  getCompensationHandler,
  createCompensationHandler,
  listLoansHandler,
  createLoanHandler,
  listPeriodsHandler,
  createPeriodHandler,
  calculateRunHandler,
  lockRunHandler,
  listPayslipsHandler,
} from '../controllers/payrollController.js';

const router = Router();

// Salary components & structures
router.get('/admin/hr/payroll/components', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.config'), listComponentsHandler);
router.post('/admin/hr/payroll/components', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.config'), createComponentHandler);
router.get('/admin/hr/payroll/structures', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.config'), listStructuresHandler);
router.get('/admin/hr/payroll/statutory-rules', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.config'), listStatutoryRulesHandler);
router.post('/admin/hr/payroll/statutory-rules', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.config'), createStatutoryRuleHandler);

// Compensations
router.get('/admin/hr/employees/:id/compensation', requireAuth, enforcePasswordChange, requirePermission('hr.salary.read'), getCompensationHandler);
router.post('/admin/hr/employees/:id/compensation', requireAuth, enforcePasswordChange, requirePermission('hr.salary.update'), createCompensationHandler);

// Loans
router.get('/admin/hr/loans', requireAuth, enforcePasswordChange, requirePermission('hr.loan.manage'), listLoansHandler);
router.post('/admin/hr/loans', requireAuth, enforcePasswordChange, requirePermission('hr.loan.manage'), createLoanHandler);

// Periods & Runs
router.get('/admin/hr/payroll/periods', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.prepare'), listPeriodsHandler);
router.post('/admin/hr/payroll/periods', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.config'), createPeriodHandler);
router.post('/admin/hr/payroll/periods/:periodId/calculate', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.prepare'), calculateRunHandler);
router.post('/admin/hr/payroll/runs/:runId/lock', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.lock'), lockRunHandler);

// Payslips
router.get('/admin/hr/payroll/payslips', requireAuth, enforcePasswordChange, requirePermission('hr.payroll.view_all'), listPayslipsHandler);

export default router;
