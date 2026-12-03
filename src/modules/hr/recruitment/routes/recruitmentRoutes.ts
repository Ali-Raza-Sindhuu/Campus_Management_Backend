import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { config } from '../../../../config/env.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import {
  listStaffingNormsHandler,
  createStaffingNormHandler,
  listRequisitionsHandler,
  createRequisitionHandler,
  getRequisitionHandler,
  updateRequisitionHandler,
  submitRequisitionHandler,
  approveRequisitionHandler,
  rejectRequisitionHandler,
  returnRequisitionHandler,
  resubmitRequisitionHandler,
  cancelRequisitionHandler,
  openRequisitionHandler,
  closeRequisitionHandler,
  fillRequisitionHandler,
  getRequisitionApprovalHistoryHandler,
  listRequisitionApprovalChainsHandler,
  configureRequisitionApprovalChainHandler,
  createCandidateHandler,
  hireCandidateHandler,
  listOnboardingTasksHandler,
  createOnboardingTaskHandler,
  updateOnboardingTaskHandler,
  listOnboardingTemplatesHandler,
  createOnboardingTemplateHandler,
  listRequisitionApprovalInboxHandler,
  getRequisitionApprovalInboxItemHandler,
  retryRequisitionApprovalRoutingHandler,
} from '../controllers/recruitmentController.js';
import {
  approveRecruitmentOfferHandler,
  cancelRecruitmentRoundHandler,
  completeCandidateOnboardingTaskHandler,
  completeRecruitmentRoundHandler,
  createRecruitmentOfferHandler,
  decidePublicOfferHandler,
  downloadCandidateDocumentHandler,
  getRecruitmentCandidateHandler,
  issueRecruitmentOfferHandler,
  listCandidateDocumentsHandler,
  listCandidateNotificationsHandler,
  listCandidateOnboardingTasksHandler,
  listRecruitmentRoundsHandler,
  listRecruitmentOffersHandler,
  listRecruitmentCandidatesHandler,
  recordSelectionDecisionHandler,
  rescheduleRecruitmentRoundHandler,
  scheduleRecruitmentRoundHandler,
  screenRecruitmentCandidateHandler,
  submitRecruitmentScoreHandler,
  updateRecruitmentCandidateStatusHandler,
  verifyCandidateDocumentHandler,
  verifyCandidateQualificationHandler,
  withdrawRecruitmentOfferHandler,
} from '../controllers/recruitmentLifecycleController.js';
import {
  getPublicApplicationStatusHandler,
  getPublicVacancyHandler,
  listPublicVacanciesHandler,
  submitPublicApplicationHandler,
  withdrawPublicApplicationHandler,
} from '../controllers/recruitmentPublicController.js';
import { createVacancyDraftHandler, deleteVacancyAttachmentHandler, getPublicVacancyAttachmentHandler, getVacancyHistoryHandler, listApprovedRequisitionsAwaitingVacancyHandler, listVacancyWorkspaceHandler, updateVacancyDraftHandler, uploadVacancyAttachmentHandler, vacancyActionHandler } from '../controllers/vacancyController.js';

const router = Router();
const applicationUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxFileSize, files: 6 },
  fileFilter: (_request, file, callback) => {
    if (!['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)) {
      callback(new HrError('Only PDF, JPEG, and PNG application documents are accepted', 400));
      return;
    }
    callback(null, true);
  },
});
const applicationRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many applications. Try again later.', errors: [] },
});
const candidatePortalRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many candidate portal requests. Try again later.', errors: [] },
});

// Public careers and candidate portal
router.get('/public/hr/recruitment/vacancies', listPublicVacanciesHandler);
router.get('/public/hr/recruitment/vacancies/:slug', getPublicVacancyHandler);
router.get('/public/hr/recruitment/vacancies/:slug/attachments/:attachmentId', getPublicVacancyAttachmentHandler);
router.post('/public/hr/recruitment/vacancies/:slug/applications', applicationRateLimit, applicationUpload.array('documents', 6), submitPublicApplicationHandler);
router.post('/public/hr/recruitment/applications/status', candidatePortalRateLimit, getPublicApplicationStatusHandler);
router.post('/public/hr/recruitment/applications/withdraw', candidatePortalRateLimit, withdrawPublicApplicationHandler);
router.post('/public/hr/recruitment/offers/:token/decision', candidatePortalRateLimit, decidePublicOfferHandler);

router.get('/admin/hr/recruitment/vacancies', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), listVacancyWorkspaceHandler);
router.get('/admin/hr/recruitment/vacancies/approved-requisitions', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), listApprovedRequisitionsAwaitingVacancyHandler);
router.post('/admin/hr/recruitment/vacancies/from-requisition/:requisitionId', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), createVacancyDraftHandler);
router.patch('/admin/hr/recruitment/vacancies/:id', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), updateVacancyDraftHandler);
router.post('/admin/hr/recruitment/vacancies/:id/attachments', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single('file'), uploadVacancyAttachmentHandler);
router.delete('/admin/hr/recruitment/vacancies/:id/attachments/:attachmentId', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), deleteVacancyAttachmentHandler);
router.get('/admin/hr/recruitment/vacancies/:id/history', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), getVacancyHistoryHandler);
router.post('/admin/hr/recruitment/vacancies/:id/:action', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), vacancyActionHandler);

// Staffing norms
router.get('/admin/hr/config/staffing-norms', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listStaffingNormsHandler);
router.post('/admin/hr/config/staffing-norms', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), createStaffingNormHandler);

// Requisitions
router.get('/admin/hr/recruitment/approval-inbox', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), listRequisitionApprovalInboxHandler);
router.get('/admin/hr/recruitment/approval-inbox/:id', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), getRequisitionApprovalInboxItemHandler);
router.post('/admin/hr/recruitment/requisitions/:id/retry-approval-routing', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), retryRequisitionApprovalRoutingHandler);
router.get('/admin/hr/recruitment/requisitions', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), listRequisitionsHandler);
router.post('/admin/hr/recruitment/requisitions', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), createRequisitionHandler);
router.get('/admin/hr/recruitment/requisitions/:id', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), getRequisitionHandler);
router.patch('/admin/hr/recruitment/requisitions/:id', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), updateRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/submit', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), submitRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/resubmit', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), resubmitRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/approve', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), approveRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/reject', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), rejectRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/return', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), returnRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/cancel', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), cancelRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/open', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), openRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/close', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), closeRequisitionHandler);
router.post('/admin/hr/recruitment/requisitions/:id/fill', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.approve'), fillRequisitionHandler);
router.get('/admin/hr/recruitment/requisitions/:id/approval-history', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.requisition.create'), getRequisitionApprovalHistoryHandler);
router.get('/admin/hr/recruitment/approval-chains', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listRequisitionApprovalChainsHandler);
router.put('/admin/hr/recruitment/approval-chains', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), configureRequisitionApprovalChainHandler);

// Candidates
router.get('/admin/hr/recruitment/candidates', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listRecruitmentCandidatesHandler);
router.post('/admin/hr/recruitment/candidates', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), createCandidateHandler);
router.get('/admin/hr/recruitment/candidates/:id', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), getRecruitmentCandidateHandler);
router.patch('/admin/hr/recruitment/candidates/:id/status', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), updateRecruitmentCandidateStatusHandler);
router.post('/admin/hr/recruitment/candidates/:id/eligibility-screen', requireAuth, enforcePasswordChange, requirePermission('hr.eligibility.evaluate'), screenRecruitmentCandidateHandler);
router.patch('/admin/hr/recruitment/candidates/:id/qualifications/:index/verify', requireAuth, enforcePasswordChange, requirePermission('hr.qualification.verify'), verifyCandidateQualificationHandler);
router.get('/admin/hr/recruitment/candidates/:id/documents', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listCandidateDocumentsHandler);
router.get('/admin/hr/recruitment/candidates/:id/documents/:documentId/file', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), downloadCandidateDocumentHandler);
router.patch('/admin/hr/recruitment/candidates/:id/documents/:documentId/verify', requireAuth, enforcePasswordChange, requirePermission('hr.document.verify'), verifyCandidateDocumentHandler);
router.get('/admin/hr/recruitment/candidates/:id/notifications', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listCandidateNotificationsHandler);
router.get('/admin/hr/recruitment/candidates/:id/onboarding-tasks', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listCandidateOnboardingTasksHandler);
router.patch('/admin/hr/recruitment/onboarding/tasks/:id/candidate-status', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), completeCandidateOnboardingTaskHandler);

// Interviews
router.get('/admin/hr/recruitment/interview-rounds', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listRecruitmentRoundsHandler);
router.post('/admin/hr/recruitment/candidates/:id/interviews', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), scheduleRecruitmentRoundHandler);
router.post('/admin/hr/recruitment/interview-rounds/:roundId/reschedule', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), rescheduleRecruitmentRoundHandler);
router.post('/admin/hr/recruitment/interview-rounds/:roundId/cancel', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), cancelRecruitmentRoundHandler);
router.post('/admin/hr/recruitment/interview-rounds/:roundId/score', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.interview.score'), submitRecruitmentScoreHandler);
router.post('/admin/hr/recruitment/interview-rounds/:roundId/complete', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), completeRecruitmentRoundHandler);
router.post('/admin/hr/recruitment/candidates/:id/selection-decision', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.hire'), recordSelectionDecisionHandler);

// Offers
router.get('/admin/hr/recruitment/offers', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), listRecruitmentOffersHandler);
router.post('/admin/hr/recruitment/candidates/:id/offers', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), createRecruitmentOfferHandler);
router.post('/admin/hr/recruitment/offers/:offerId/approve', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.hire'), approveRecruitmentOfferHandler);
router.post('/admin/hr/recruitment/offers/:offerId/issue', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.hire'), issueRecruitmentOfferHandler);
router.post('/admin/hr/recruitment/offers/:offerId/withdraw', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.candidate.manage'), withdrawRecruitmentOfferHandler);

// Hire
router.post('/admin/hr/candidates/:id/hire', requireAuth, enforcePasswordChange, requirePermission('hr.recruitment.hire'), hireCandidateHandler);

router.get('/admin/hr/onboarding/tasks', requireAuth, enforcePasswordChange, requirePermission('hr.employee.read'), listOnboardingTasksHandler);
router.post('/admin/hr/onboarding/tasks', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), createOnboardingTaskHandler);
router.patch('/admin/hr/onboarding/tasks/:id/status', requireAuth, enforcePasswordChange, requirePermission('hr.employee.update'), updateOnboardingTaskHandler);
router.get('/admin/hr/onboarding/templates', requireAuth, enforcePasswordChange, requirePermission('hr.config.read'), listOnboardingTemplatesHandler);
router.post('/admin/hr/onboarding/templates', requireAuth, enforcePasswordChange, requirePermission('hr.config.manage'), createOnboardingTemplateHandler);

export default router;
