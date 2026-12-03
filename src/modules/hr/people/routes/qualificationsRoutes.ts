import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listQualificationsHandler,
  createQualificationHandler,
  verifyQualificationHandler,
  listExperiencesHandler,
  createExperienceHandler,
  listPublicationsHandler,
  createPublicationHandler,
  getResearchProfileHandler,
  putResearchProfileHandler,
  listRegistrationsHandler,
  createRegistrationHandler,
  getEligibilityHandler,
  postEligibilityOverrideHandler,
  listEligibilityRulesHandler,
  listSupervisionRulesHandler,
} from '../controllers/qualificationsController.js';

const router = Router();

// Qualifications
router.get('/admin/hr/employees/:id/qualifications', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), listQualificationsHandler);
router.post('/admin/hr/employees/:id/qualifications', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), createQualificationHandler);
router.post('/admin/hr/qualifications/:qualId/verify', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.verify'), verifyQualificationHandler);

// Experiences
router.get('/admin/hr/employees/:id/experiences', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), listExperiencesHandler);
router.post('/admin/hr/employees/:id/experiences', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), createExperienceHandler);

// Publications
router.get('/admin/hr/employees/:id/publications', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), listPublicationsHandler);
router.post('/admin/hr/employees/:id/publications', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), createPublicationHandler);
router.get('/admin/hr/employees/:id/research-profile', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), getResearchProfileHandler);
router.put('/admin/hr/employees/:id/research-profile', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), putResearchProfileHandler);

// Registrations
router.get('/admin/hr/employees/:id/registrations', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), listRegistrationsHandler);
router.post('/admin/hr/employees/:id/registrations', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.manage'), createRegistrationHandler);

// Eligibility evaluation & overrides
router.get('/admin/hr/employees/:id/eligibility', requireAuth, enforcePasswordChange, requirePermission('hr.eligibility.evaluate'), getEligibilityHandler);
router.post('/admin/hr/employees/:id/eligibility/override', requireAuth, enforcePasswordChange, requirePermission('hr.eligibility.override'), postEligibilityOverrideHandler);

// Config
router.get('/admin/hr/config/eligibility-rules', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listEligibilityRulesHandler);
router.get('/admin/hr/config/supervision-rules', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listSupervisionRulesHandler);

export default router;
