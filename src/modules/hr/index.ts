import { Router } from 'express';
import { hrErrorHandler } from './access/services/hrHttp.js';
import { requireAuth } from '../../middlewares/auth.js';
import { ensureHrDevelopmentActor } from './access/middleware/hrDevelopmentActor.js';
import foundationRoutes from './people/routes/foundationRoutes.js';
import employeeRoutes from './people/routes/employeeRoutes.js';
import qualificationsRoutes from './people/routes/qualificationsRoutes.js';
import appointmentRoutes from './appointments/routes/appointmentRoutes.js';
import lifecycleRoutes from './appointments/routes/lifecycleRoutes.js';
import recruitmentRoutes from './recruitment/routes/recruitmentRoutes.js';
import teachingRoutes from './teaching/routes/teachingRoutes.js';
import attendanceRoutes from './attendance/routes/attendanceRoutes.js';
import hr4Routes from './attendance/routes/hr4Routes.js';
import appraisalRoutes from './performance/routes/appraisalRoutes.js';
import payrollRoutes from './payroll/routes/payrollRoutes.js';
import hr3Routes from './payroll/routes/hr3Routes.js';
import hr5Routes from './payroll/routes/hr5Routes.js';
import hr6Routes from './teaching/routes/hr6Routes.js';
import hr7Routes from './performance/routes/hr7Routes.js';
import separationRoutes from './appointments/routes/separationRoutes.js';
import hr9Routes from './reports/routes/hr9Routes.js';
import reportsRoutes from './reports/routes/reportsRoutes.js';
import performancePlanningRoutes from './performance/routes/performancePlanningRoutes.js';
import qaRoutes from './quality/routes/qaRoutes.js';

const router = Router();
router.use('/admin/hr', requireAuth, ensureHrDevelopmentActor);

router.use(foundationRoutes);
router.use(employeeRoutes);
router.use(qualificationsRoutes);
router.use(appointmentRoutes);
router.use(lifecycleRoutes);
router.use(recruitmentRoutes);
router.use(teachingRoutes);
router.use(attendanceRoutes);
router.use(hr4Routes);
router.use(appraisalRoutes);
router.use(payrollRoutes);
router.use(hr3Routes);
router.use(hr5Routes);
router.use(hr6Routes);
router.use(hr7Routes);
router.use(separationRoutes);
router.use(hr9Routes);
router.use(reportsRoutes);
router.use(performancePlanningRoutes);
router.use(qaRoutes);

// Error handler must be last
router.use(hrErrorHandler);

export { HrError } from '../../services/hr/hrErrors.js';
export { getPermissionsForRole, roleHasPermission } from '../../services/hr/permissionService.js';
export { HrEmployee } from './people/models/employee.js';
export { HrCandidate } from './recruitment/models/recruitment.js';
export { HrEligibilityRule } from './people/models/qualifications.js';
export { CohortAdvisor, SectionInstructor } from './teaching/models/teaching.js';
export { assignSectionInstructor } from './teaching/services/teachingService.js';
export { pageParams } from './access/services/hrHttp.js';
export { todayIso } from './people/services/dates.js';

export default router;
