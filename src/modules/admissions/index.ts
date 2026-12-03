import { Router } from 'express';
import studentSISRoutes from './student-records/routes/studentSISRoutes.js';
import admissionConfigRoutes from './applications/routes/admissionConfigRoutes.js';
import admissionWorkflowRoutes from './applications/routes/admissionWorkflowRoutes.js';
import admissionFineRoutes from './fees/routes/admissionFineRoutes.js';
import admissionManagementRoutes from './applications/routes/admissionManagementRoutes.js';
import admissionRoutes from './applications/routes/admissionRoutes.js';
import adminRoutes from './admin/routes/adminRoutes.js';
import admissionAdvertisementRoutes from './catalog/routes/admissionAdvertisementRoutes.js';

const router = Router();
router.use(studentSISRoutes);
router.use(admissionConfigRoutes);
router.use(admissionWorkflowRoutes);
router.use(admissionFineRoutes);
router.use(admissionManagementRoutes);
router.use(admissionRoutes);
router.use(adminRoutes);
router.use(admissionAdvertisementRoutes);

export * from './applications/models/admissionWorkflow.js';
export * from './student-records/models/admissionManagement.js';
export {
  getStudentActivationSummary,
} from './student-records/services/activationSummary.js';
export {
  deliverPendingAdmissionEmails,
  queueAdmissionEmail,
} from './notifications/services/admissionEmailService.js';

export default router;
