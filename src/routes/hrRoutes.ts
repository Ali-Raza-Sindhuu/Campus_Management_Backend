import { Router } from 'express';
import { hrErrorHandler } from '../lib/hrHttp.js';
import { requireAuth } from '../middlewares/auth.js';
import { ensureHrDevelopmentActor } from '../middlewares/hrDevelopmentActor.js';
import foundationRoutes from './hr/foundationRoutes.js';
import employeeRoutes from './hr/employeeRoutes.js';
import qualificationsRoutes from './hr/qualificationsRoutes.js';
import appointmentRoutes from './hr/appointmentRoutes.js';
import recruitmentRoutes from './hr/recruitmentRoutes.js';
import teachingRoutes from './hr/teachingRoutes.js';
import attendanceRoutes from './hr/attendanceRoutes.js';
import appraisalRoutes from './hr/appraisalRoutes.js';
import payrollRoutes from './hr/payrollRoutes.js';
import reportsRoutes from './hr/reportsRoutes.js';
import performancePlanningRoutes from './hr/performancePlanningRoutes.js';
import qaRoutes from './hr/qaRoutes.js';

const router = Router();
router.use('/admin/hr', requireAuth, ensureHrDevelopmentActor);

router.use(foundationRoutes);
router.use(employeeRoutes);
router.use(qualificationsRoutes);
router.use(appointmentRoutes);
router.use(recruitmentRoutes);
router.use(teachingRoutes);
router.use(attendanceRoutes);
router.use(appraisalRoutes);
router.use(payrollRoutes);
router.use(reportsRoutes);
router.use(performancePlanningRoutes);
router.use(qaRoutes);

// Error handler must be last
router.use(hrErrorHandler);

export default router;