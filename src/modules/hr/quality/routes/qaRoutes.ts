import { Router } from 'express';
import { requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import {
  getHrQaOverviewHandler,
  createHrQaRunHandler,
  completeHrQaRunHandler,
  submitHrQaResultHandler,
  getHrQaRunHandler,
  listHrQaMockAdaptersHandler,
} from '../controllers/qaController.js';

const router = Router();
const qaAdmin = [requireAuth, enforcePasswordChange, requireRoles('SUPER_ADMIN', 'ADMIN')];

router.get('/admin/hr/qa/overview', ...qaAdmin, getHrQaOverviewHandler);
router.get('/admin/hr/qa/mock-adapters', ...qaAdmin, listHrQaMockAdaptersHandler);
router.post('/admin/hr/qa/runs', ...qaAdmin, createHrQaRunHandler);
router.get('/admin/hr/qa/runs/:id', ...qaAdmin, getHrQaRunHandler);
router.post('/admin/hr/qa/runs/:id/complete', ...qaAdmin, completeHrQaRunHandler);
router.post('/admin/hr/qa/runs/:id/results', ...qaAdmin, submitHrQaResultHandler);

export default router;
