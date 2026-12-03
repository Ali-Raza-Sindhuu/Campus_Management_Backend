import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listRatingScalesHandler,
  createRatingScaleHandler,
  listAppraisalTemplatesHandler,
  createAppraisalTemplateHandler,
  listCyclesHandler,
  createCycleHandler,
  openCycleHandler,
  listAppraisalsHandler,
  submitSelfScoresHandler,
  submitManagerReviewHandler,
  listTenureReviewsHandler,
  scheduleTenureReviewHandler,
} from '../controllers/appraisalController.js';

const router = Router();

// Rating scales & templates
router.get('/admin/hr/appraisal/scales', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.config'), listRatingScalesHandler);
router.post('/admin/hr/appraisal/scales', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.config'), createRatingScaleHandler);
router.get('/admin/hr/appraisal/templates', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.config'), listAppraisalTemplatesHandler);
router.post('/admin/hr/appraisal/templates', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.config'), createAppraisalTemplateHandler);

// Cycles
router.get('/admin/hr/appraisal/cycles', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage'), listCyclesHandler);
router.post('/admin/hr/appraisal/cycles', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage'), createCycleHandler);
router.post('/admin/hr/appraisal/cycles/:id/open', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage'), openCycleHandler);

// Appraisals
router.get('/admin/hr/appraisals', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage'), listAppraisalsHandler);
router.post('/admin/hr/appraisals/:id/self-review', requireAuth, enforcePasswordChange, requirePermission('hr.self.appraisal'), submitSelfScoresHandler);
router.post('/admin/hr/appraisals/:id/manager-review', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.review'), submitManagerReviewHandler);

// Tenure reviews
router.get('/admin/hr/tenure/reviews', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage'), listTenureReviewsHandler);
router.post('/admin/hr/tenure/reviews', requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage'), scheduleTenureReviewHandler);

export default router;
