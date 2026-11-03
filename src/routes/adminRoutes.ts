import { Router } from 'express';
import { dashboard, adminMasterSummary } from '../controllers/adminController.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';
const router = Router();
const admin = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN')];
router.get('/admin/dashboard', ...admin, dashboard);
router.get('/admin/master-summary', ...admin, adminMasterSummary);
export default router;
