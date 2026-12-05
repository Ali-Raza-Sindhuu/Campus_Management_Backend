import type { Transaction } from 'sequelize';
import { AdmissionAccount, AdmissionApplication } from '../../../../models/index.js';
import { ApplicantAuthProfile } from '../../applications/models/applicantAuth.js';
import { AdmissionEnrollment, Notification } from '../../applications/models/admissionWorkflow.js';
import { queueAdmissionEmail } from './admissionEmailService.js';
import { dispatchApplicationCommunicationEvent } from '../../applications/services/admissionCommunicationsService.js';

function communicationEventType(eventType: string): string | null {
  const aliases: Record<string, string> = {
    STATUS_SUBMIT: 'APPLICATION_SUBMITTED',
    STATUS_SUBMITTED: 'APPLICATION_SUBMITTED',
    APPLICATION_SUBMITTED: 'APPLICATION_SUBMITTED',
    STATUS_CORRECTION_REQUIRED: 'CORRECTION_REQUESTED',
    CORRECTION_REQUESTED: 'CORRECTION_REQUESTED',
    STATUS_VERIFIED: 'APPLICATION_VERIFIED',
    APPLICATION_VERIFIED: 'APPLICATION_VERIFIED',
    SLIP_PUBLISHED: 'SLIP_PUBLISHED',
    RESULTS_PUBLISHED: 'RESULTS_PUBLISHED',
    OFFER_CREATED: 'OFFER_ISSUED',
    OFFER_ISSUED: 'OFFER_ISSUED',
    PAYMENT_VERIFY: 'PAYMENT_RECEIVED',
    PAYMENT_VERIFIED: 'PAYMENT_RECEIVED',
    PAYMENT_RECEIVED: 'PAYMENT_RECEIVED',
    ADMISSION_DEFERRAL_APPROVED: 'DEFERRAL_DECIDED',
    DEFERRAL_DECIDED: 'DEFERRAL_DECIDED',
    ENROLLMENT_APPROVED: 'ENROLLED',
    STUDENT_ACCOUNT_ACTIVATED: 'ENROLLED',
    ENROLLED: 'ENROLLED',
  };
  return aliases[eventType] ?? null;
}

export async function notifyApplication(application: AdmissionApplication, eventKey: string, eventType: string, title: string, message: string, transaction: Transaction): Promise<void> {
  let userId: number | null = null;
  let emailEnabled = true;
  let inAppEnabled = true;
  if (application.admissionAccountId) {
    const [account, authProfile] = await Promise.all([
      AdmissionAccount.findByPk(application.admissionAccountId, { transaction }),
      ApplicantAuthProfile.findByPk(application.admissionAccountId, { transaction }),
    ]);
    userId = account?.userId ?? null;
    emailEnabled = authProfile?.profileData?.notificationPreferences?.emailEnabled ?? true;
    inAppEnabled = authProfile?.profileData?.notificationPreferences?.inAppEnabled ?? true;
  } else {
    const enrollment = await AdmissionEnrollment.findOne({ where: { applicationId: application.id }, transaction });
    userId = enrollment?.studentUserId ?? null;
  }
  if (userId && inAppEnabled) await Notification.findOrCreate({ where: { eventKey }, defaults: { userId, eventKey, eventType, title, message }, transaction });
  const profile = (application.applicantProfile ?? {}) as Record<string, unknown>;
  const email = typeof profile.email === 'string' ? profile.email : '';
  const configuredEvent = communicationEventType(eventType);
  const communications = configuredEvent
    ? await dispatchApplicationCommunicationEvent({ application, eventKey, eventType: configuredEvent, extra: { message }, transaction })
    : { configuredEmail: false };
  if (emailEnabled && !communications.configuredEmail) {
    await queueAdmissionEmail({ eventKey, recipient: email, subject: title, body: message, transaction });
  }
}
