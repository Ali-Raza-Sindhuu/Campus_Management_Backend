import nodemailer from 'nodemailer';
import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import { config } from '../../../../config/env.js';
import { AdmissionEmailOutbox } from '../../applications/models/admissionWorkflow.js';
import { AdmissionCommunicationDelivery } from '../../student-records/models/admissionCommunications.js';
import { communicationRetryAt } from '../../applications/services/admissionCommunicationsPolicy.js';

export class EmailConfigurationError extends Error {}

function smtpConfigError(): EmailConfigurationError {
  return new EmailConfigurationError('SMTP email delivery is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USERNAME, SMTP_PASSWORD, SMTP_FROM_EMAIL, SMTP_FROM_NAME, and SMTP_SECURE.');
}

async function updateCommunicationDelivery(
  outboxId: number,
  status: 'SENT' | 'FAILED',
  attempts: number,
  failureReason: string | null,
  nextAttemptAt?: Date,
  sentAt?: Date,
): Promise<void> {
  await AdmissionCommunicationDelivery.update({
    status,
    attempts,
    failureReason,
    ...(nextAttemptAt ? { nextAttemptAt } : {}),
    ...(sentAt ? { sentAt } : {}),
  }, { where: { providerReference: `EMAIL_OUTBOX:${outboxId}` } });
}

export async function queueAdmissionEmail(input: { eventKey: string; recipient: string; subject: string; body: string; transaction?: Transaction }): Promise<void> {
  if (!input.recipient.trim()) return;
  await AdmissionEmailOutbox.findOrCreate({
    where: { eventKey: input.eventKey },
    defaults: { eventKey: input.eventKey, recipient: input.recipient.trim().toLowerCase(), subject: input.subject, body: input.body, status: 'PENDING', attempts: 0, nextAttemptAt: new Date() },
    transaction: input.transaction,
  });
}

export async function deliverPendingAdmissionEmails(limit = 25): Promise<{ sent: number; failed: number }> {
  const pending = await AdmissionEmailOutbox.findAll({ where: { status: { [Op.in]: ['PENDING', 'FAILED'] }, nextAttemptAt: { [Op.lte]: new Date() }, attempts: { [Op.lt]: 5 } }, order: [['id', 'ASC']], limit });
  if (!pending.length) return { sent: 0, failed: 0 };
  if (!config.email.host || !config.email.username || !config.email.password || !config.email.fromEmail) {
    for (const item of pending) {
      const attempts = item.attempts + 1;
      const nextAttemptAt = new Date(Date.now() + 15 * 60 * 1000);
      await item.update({ status: 'FAILED', attempts, lastError: smtpConfigError().message, nextAttemptAt });
      await updateCommunicationDelivery(Number(item.id), 'FAILED', attempts, smtpConfigError().message, nextAttemptAt);
    }
    throw smtpConfigError();
  }
  const transporter = nodemailer.createTransport({ host: config.email.host, port: config.email.port, secure: config.email.secure, auth: { user: config.email.username, pass: config.email.password } });
  let sent = 0; let failed = 0;
  for (const item of pending) {
    let failureReason: string | null = null;
    try {
      await transporter.sendMail({ from: `${config.email.fromName} <${config.email.fromEmail}>`, to: item.recipient, subject: item.subject, text: item.body });
    } catch (error) {
      failureReason = error instanceof Error ? error.message.slice(0, 1000) : 'SMTP delivery failed';
    }
    if (!failureReason) {
      const sentAt = new Date();
      await item.update({ status: 'SENT', attempts: item.attempts + 1, lastError: null, sentAt });
      await updateCommunicationDelivery(Number(item.id), 'SENT', item.attempts + 1, null, undefined, sentAt);
      sent += 1;
    } else {
      const nextAttemptAt = communicationRetryAt(new Date(), item.attempts);
      await item.update({ status: 'FAILED', attempts: item.attempts + 1, lastError: failureReason, nextAttemptAt });
      await updateCommunicationDelivery(Number(item.id), 'FAILED', item.attempts + 1, failureReason, nextAttemptAt);
      failed += 1;
    }
  }
  return { sent, failed };
}
