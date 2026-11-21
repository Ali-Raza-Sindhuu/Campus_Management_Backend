import { Router } from 'express';
import { requireAuth } from '../../middlewares/auth.js';
import { enforcePasswordChange } from '../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../middlewares/hrPermissions.js';
import {
  listStaffingNormsHandler,
  createStaffingNormHandler,
  listRequisitionsHandler,
  createRequisitionHandler,
  approveRequisitionHandler,
  listCandidatesHandler,
  createCandidateHandler,
  updateCandidateStatusHandler,
  listInterviewRoundsHandler,
  scheduleInterviewRoundHandler,
  submitInterviewScoreHandler,
  listOffersHandler,
  createOfferHandler,
  acceptOfferHandler,
  hireCandidateHandler,
  listOnboardingTasksHandler,
  createOnboardingTaskHandler,
  updateOnboardingTaskHandler,
  listOnboardingTemplatesHandler,
  createOnboardingTemplateHandler,
} from '../../controllers/hr/recruitmentController.js';

const router = Router();

// Staffing norms
router.get('/admin/hr/config/staffing-norms', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listStaffingNormsHandler);
router.post('/admin/hr/config/staffing-norms', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), createStaffingNormHandler);

// Requisitions
router.get('/admin/hr/recruitment/requisitions', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), listRequisitionsHandler);
router.post('/admin/hr/recruitment/requisitions', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), createRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/approve', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), approveRequisitionHandler);

// Candidates
router.get('/admin/hr/recruitment/candidates', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listCandidatesHandler);
router.post('/admin/hr/recruitment/candidates', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), createCandidateHandler);
router.patch('/admin/hr/recruitment/candidates/:id/status', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), updateCandidateStatusHandler);

// Interviews
router.get('/admin/hr/recruitment/interview-rounds', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listInterviewRoundsHandler);
router.post('/admin/hr/recruitment/candidates/:id/interviews', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), scheduleInterviewRoundHandler);
router.post('/admin/hr/recruitment/interview-rounds/:roundId/score', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.interview.score'), submitInterviewScoreHandler);

// Offers
router.get('/admin/hr/recruitment/offers', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listOffersHandler);
router.post('/admin/hr/recruitment/candidates/:id/offers', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), createOfferHandler);
router.post('/admin/hr/recruitment/offers/:offerId/accept', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), acceptOfferHandler);

// Hire
router.post('/admin/hr/candidates/:id/hire', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.hire'), hireCandidateHandler);

router.get('/admin/hr/onboarding/tasks', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listOnboardingTasksHandler);
router.post('/admin/hr/onboarding/tasks', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), createOnboardingTaskHandler);
router.patch('/admin/hr/onboarding/tasks/:id/status', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), updateOnboardingTaskHandler);
router.get('/admin/hr/onboarding/templates', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listOnboardingTemplatesHandler);
router.post('/admin/hr/onboarding/templates', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), createOnboardingTemplateHandler);

export default router;
