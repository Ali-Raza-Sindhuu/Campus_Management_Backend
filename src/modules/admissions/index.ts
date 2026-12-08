import { Router } from 'express';
import studentSISRoutes from './student-records/routes/studentSISRoutes.js';
import sisStudentRoutes from './student-records/routes/sisStudentRoutes.js';
import sisGuardianEducationRoutes from './student-records/routes/sisGuardianEducationRoutes.js';
import sisDocumentRoutes from './student-records/routes/sisDocumentRoutes.js';
import sisCorrectionRoutes from './student-records/routes/sisCorrectionRoutes.js';
import sisNumberRuleRoutes from './student-records/routes/sisNumberRuleRoutes.js';
import sisAllocationRoutes from './student-records/routes/sisAllocationRoutes.js';
import sisImportRoutes from './student-records/routes/sisImportRoutes.js';
import sisStatusWorkflowRoutes from './student-records/routes/sisStatusWorkflowRoutes.js';
import sisTransferRoutes from './student-records/routes/sisTransferRoutes.js';
import sisStandingRoutes from './student-records/routes/sisStandingRoutes.js';
import sisGraduationClearanceRoutes from './student-records/routes/sisGraduationClearanceRoutes.js';
import sisHoldRoutes from './student-records/routes/sisHoldRoutes.js';
import sisIdCardRoutes from './student-records/routes/sisIdCardRoutes.js';
import sisMedicalRoutes from './student-records/routes/sisMedicalRoutes.js';
import sisDisciplineRoutes from './student-records/routes/sisDisciplineRoutes.js';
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
import admissionPaymentRoutes from './applications/routes/admissionPaymentRoutes.js';
import admissionEnrollmentFeeRoutes from './applications/routes/admissionEnrollmentFeeRoutes.js';
import admissionEnrollmentRoutes from './applications/routes/admissionEnrollmentRoutes.js';
import admissionGrievanceRoutes from './applications/routes/admissionGrievanceRoutes.js';
import admissionReportRoutes from './applications/routes/admissionReportRoutes.js';
import admissionDashboardRoutes from './applications/routes/admissionDashboardRoutes.js';
import admissionAidRoutes from './applications/routes/admissionAidRoutes.js';
import admissionSpecialCasesRoutes from './applications/routes/admissionSpecialCasesRoutes.js';
import admissionTransferRoutes from './applications/routes/admissionTransferRoutes.js';
import admissionConditionalCommitteeRoutes from './applications/routes/admissionConditionalCommitteeRoutes.js';
import admissionCommunicationsRoutes from './applications/routes/admissionCommunicationsRoutes.js';

const router = Router();
router.use(studentSISRoutes);
router.use(sisStudentRoutes);
router.use(sisGuardianEducationRoutes);
router.use(sisDocumentRoutes);
router.use(sisCorrectionRoutes);
router.use(sisNumberRuleRoutes);
router.use(sisAllocationRoutes);
router.use(sisImportRoutes);
router.use(sisStatusWorkflowRoutes);
router.use(sisTransferRoutes);
router.use(sisStandingRoutes);
router.use(sisGraduationClearanceRoutes);
router.use(sisHoldRoutes);
router.use(sisIdCardRoutes);
router.use(sisMedicalRoutes);
router.use(sisDisciplineRoutes);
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
router.use(admissionPaymentRoutes);
router.use(admissionConditionalCommitteeRoutes);
router.use(admissionCommunicationsRoutes);
router.use(admissionEnrollmentFeeRoutes);
router.use(admissionEnrollmentRoutes);
router.use(admissionGrievanceRoutes);
router.use(admissionReportRoutes);
router.use(admissionDashboardRoutes);
router.use(admissionAidRoutes);
router.use(admissionTransferRoutes);
router.use(admissionSpecialCasesRoutes);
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
  queueDueCommunicationDeliveries,
  queueAppointmentReminders,
  processAdmissionCommunicationQueue,
} from './applications/services/admissionCommunicationsService.js';
export {
  acceptAdmissionOffer,
  confirmSeatConfirmationFee,
  declineAdmissionOffer,
} from './applications/services/admissionOfferService.js';

export default router;
