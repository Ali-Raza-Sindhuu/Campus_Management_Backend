import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.js';
import { enforcePasswordChange } from '../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../middlewares/hrPermissions.js';
import {
  listReportCatalogueHandler,
  listHrAuditLogHandler,
  runReportByKeyHandler,
  listSavedReportsHandler,
  createSavedReportHandler,
  getSavedReportHandler,
  updateSavedReportHandler,
  deleteSavedReportHandler,
  runSavedReportHandler,
  listNotificationRulesHandler,
  createNotificationRuleHandler,
  updateNotificationRuleHandler,
  listNotificationsHandler,
  markNotificationReadHandler,
  runMaintenanceHandler,
} from '../../controllers/hr/reportsController.js';

const router = Router();

router.get('/admin/hr/audit-log', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), listHrAuditLogHandler);

// Report catalogue & execution
router.get('/admin/hr/reports', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), listReportCatalogueHandler);
router.get('/admin/hr/reports/:key', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), runReportByKeyHandler);

// Saved reports
router.get('/admin/hr/saved-reports', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), listSavedReportsHandler);
router.post('/admin/hr/saved-reports', requireAuth, enforcePasswordChange, requirePermission('hr.report.export'), createSavedReportHandler);
router.get('/admin/hr/saved-reports/:id', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), getSavedReportHandler);
router.patch('/admin/hr/saved-reports/:id', requireAuth, enforcePasswordChange, requirePermission('hr.report.export'), updateSavedReportHandler);
router.delete('/admin/hr/saved-reports/:id', requireAuth, enforcePasswordChange, requirePermission('hr.report.export'), deleteSavedReportHandler);
router.post('/admin/hr/saved-reports/:id/run', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), runSavedReportHandler);

// Notification rules
router.get('/admin/hr/notification-rules', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listNotificationRulesHandler);
router.post('/admin/hr/notification-rules', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), createNotificationRuleHandler);
router.patch('/admin/hr/notification-rules/:id', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), updateNotificationRuleHandler);

// Notifications
router.get('/admin/hr/notifications', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), listNotificationsHandler);
router.post('/admin/hr/notifications/:id/read', requireAuth, enforcePasswordChange, requirePermission('hr.report.read'), markNotificationReadHandler);

// Maintenance
router.post('/admin/hr/maintenance/run', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), runMaintenanceHandler);

export default router;