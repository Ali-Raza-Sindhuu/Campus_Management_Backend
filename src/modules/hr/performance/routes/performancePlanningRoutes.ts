import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  createDevelopmentPlanHandler,
  createFeedback360Handler,
  createGoalHandler,
  listDevelopmentPlansHandler,
  listFeedback360Handler,
  listGoalsHandler,
  updateDevelopmentPlanStatusHandler,
  updateGoalProgressHandler,
} from '../controllers/performancePlanningController.js';

const router = Router();
const hrReview = [requireAuth, enforcePasswordChange, requirePermission('hr.appraisal.manage')] as const;

router.get('/admin/hr/goals', ...hrReview, listGoalsHandler);
router.post('/admin/hr/goals', ...hrReview, createGoalHandler);
router.patch('/admin/hr/goals/:id/progress', ...hrReview, updateGoalProgressHandler);
router.get('/admin/hr/development-plans', ...hrReview, listDevelopmentPlansHandler);
router.post('/admin/hr/development-plans', ...hrReview, createDevelopmentPlanHandler);
router.patch('/admin/hr/development-plans/:id/status', ...hrReview, updateDevelopmentPlanStatusHandler);
router.get('/admin/hr/feedback-360', ...hrReview, listFeedback360Handler);
router.post('/admin/hr/feedback-360', ...hrReview, createFeedback360Handler);

export default router;
