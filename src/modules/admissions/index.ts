import { Router } from 'express';
import studentSISRoutes from './student-records/routes/studentSISRoutes.js';
import admissionConfigRoutes from './applications/routes/admissionConfigRoutes.js';
import admissionWorkflowRoutes from './applications/routes/admissionWorkflowRoutes.js';
import admissionFineRoutes from './fees/routes/admissionFineRoutes.js';
import admissionManagementRoutes from './applications/routes/admissionManagementRoutes.js';
import admissionRoutes from './applications/routes/admissionRoutes.js';
import adminRoutes from './admin/routes/adminRoutes.js';
import admissionAdvertisementRoutes from './catalog/routes/admissionAdvertisementRoutes.js';
import admissionSetupRoutes from './applications/routes/admissionSetupRoutes.js';
import admissionRulesRoutes from './applications/routes/admissionRulesRoutes.js';
import admissionApplicationRoutes from './applications/routes/admissionApplicationRoutes.js';
import admissionDocumentRoutes from './applications/routes/admissionDocumentRoutes.js';
import admissionLeadRoutes from './applications/routes/admissionLeadRoutes.js';
import admissionTestRoutes from './applications/routes/admissionTestRoutes.js';
import admissionTestMarksRoutes from './applications/routes/admissionTestMarksRoutes.js';
import admissionInterviewRoutes from './applications/routes/admissionInterviewRoutes.js';
import admissionMeritListRoutes from './applications/routes/admissionMeritListRoutes.js';
import admissionOfferRoutes from './applications/routes/admissionOfferRoutes.js';
import admissionWaitlistRoutes from './applications/routes/admissionWaitlistRoutes.js';

const router = Router();
router.use(studentSISRoutes);
router.use(admissionRulesRoutes);
router.use(admissionApplicationRoutes);
router.use(admissionDocumentRoutes);
router.use(admissionLeadRoutes);
router.use(admissionTestRoutes);
router.use(admissionTestMarksRoutes);
router.use(admissionInterviewRoutes);
router.use(admissionMeritListRoutes);
router.use(admissionOfferRoutes);
router.use(admissionWaitlistRoutes);
router.use(admissionSetupRoutes);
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
export {
  acceptAdmissionOffer,
  confirmSeatConfirmationFee,
  declineAdmissionOffer,
} from './applications/services/admissionOfferService.js';

export default router;
