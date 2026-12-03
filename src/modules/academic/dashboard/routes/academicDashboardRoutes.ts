import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { academicDashboard } from '../controllers/academicDashboardController.js';
const router = Router();
router.get('/admin/academic/dashboard', requireAuth, requirePermission('academic.dashboard.view'), academicDashboard);
export default router;
