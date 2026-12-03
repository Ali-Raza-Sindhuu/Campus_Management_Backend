import type { Transaction } from 'sequelize';
import { AdmissionAccount, AdmissionApplication } from '../../../../models/index.js';
import { AdmissionEnrollment, Notification } from '../../applications/models/admissionWorkflow.js';
import { queueAdmissionEmail } from './admissionEmailService.js';

export async function notifyApplication(application: AdmissionApplication, eventKey: string, eventType: string, title: string, message: string, transaction: Transaction): Promise<void> {
  let userId: number | null = null;
  if (application.admissionAccountId) {
    const account = await AdmissionAccount.findByPk(application.admissionAccountId, { transaction });
    userId = account?.userId ?? null;
  } else {
    const enrollment = await AdmissionEnrollment.findOne({ where: { applicationId: application.id }, transaction });
    userId = enrollment?.studentUserId ?? null;
  }
  if (userId) await Notification.findOrCreate({ where: { eventKey }, defaults: { userId, eventKey, eventType, title, message }, transaction });
  const profile = (application.applicantProfile ?? {}) as Record<string, unknown>;
  const email = typeof profile.email === 'string' ? profile.email : '';
  await queueAdmissionEmail({ eventKey, recipient: email, subject: title, body: message, transaction });
}
