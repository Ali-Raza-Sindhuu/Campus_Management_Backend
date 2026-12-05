import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AcademicRecord, AdmissionAccount, AdmissionApplication, AdmissionSession, AdmissionStatusHistory, ApplicationDocument, User } from '../../../../models/index.js';
import { HrEmployee } from '../../../hr/people/models/employee.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionApplicant } from '../models/admissionApplications.js';
import { AdmissionApplicationEvent } from '../models/admissionApplications.js';
import {
  AdmissionAppointmentBooking,
  AdmissionAppointmentSlot,
  AdmissionBulkMessage,
  AdmissionCommunicationDelivery,
  AdmissionCommunicationRule,
  AdmissionCommunicationTemplate,
  AdmissionConsentRecord,
  AdmissionPrivacyRequest,
  AdmissionRetentionRule,
} from '../../student-records/models/admissionCommunications.js';
import {
  AdmissionAccommodationRequest,
  AdmissionCondition,
  AdmissionEnglishProficiencyRecord,
  AdmissionForeignCertificateEvaluation,
  AdmissionInquiry,
  AdmissionQuotaClaim,
  InternationalApplicantDetails,
} from '../../student-records/models/admissionManagement.js';
import { ApplicantAuthOtp, ApplicantAuthProfile, ApplicantAuthSession } from '../models/applicantAuth.js';
import { AdmissionEmailOutbox, AdmissionOffer } from '../models/admissionWorkflow.js';
import { createOrDedupeLead } from './admissionLeadService.js';
import { appointmentHasCapacity, communicationAllowed, nextOutsideQuietHours, retentionAccountIds, retentionEligible } from './admissionCommunicationsPolicy.js';
import { AdmissionCommunicationsError } from './admissionCommunicationErrors.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';

const eventTypes = [
  'APPLICATION_SUBMITTED', 'CORRECTION_REQUESTED', 'APPLICATION_VERIFIED', 'SLIP_PUBLISHED',
  'RESULTS_PUBLISHED', 'OFFER_ISSUED', 'OFFER_EXPIRING', 'PAYMENT_RECEIVED',
  'CONDITION_DUE', 'DEFERRAL_DECIDED', 'ENROLLED',
] as const;
type CommunicationChannel = 'EMAIL' | 'SMS' | 'WHATSAPP';
const preferenceKey: Record<CommunicationChannel, string> = {
  EMAIL: 'emailEnabled',
  SMS: 'smsEnabled',
  WHATSAPP: 'whatsappEnabled',
};
const mergeFields = new Set(['name', 'email', 'phone', 'applicationNumber', 'program', 'cycle', 'status', 'deadline', 'message', 'applicationLink']);

function renderTemplate(template: AdmissionCommunicationTemplate, values: Record<string, string>): { subject: string | null; body: string } {
  const render = (text: string) => text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, field: string) => {
    if (!mergeFields.has(field) || values[field] === undefined) {
      throw new AdmissionCommunicationsError(422, `Template merge field "${field}" is not available.`);
    }
    return values[field];
  });
  return { subject: template.subject ? render(template.subject) : null, body: render(template.body) };
}

function applicationFields(application: AdmissionApplication, account: AdmissionAccount | null): Record<string, string> {
  const profile = (application.applicantProfile ?? {}) as Record<string, unknown>;
  const session = application.get('admissionSession') as AdmissionSession | undefined;
  const email = account?.email ?? (typeof profile.email === 'string' ? profile.email : '');
  const name = account?.name ?? (typeof profile.fullName === 'string' ? profile.fullName : '');
  return {
    name,
    email,
    phone: account?.phone ?? (typeof profile.phone === 'string' ? profile.phone : ''),
    applicationNumber: application.applicationNumber ?? '',
    program: String(application.get('programName') ?? ''),
    cycle: session?.name ?? '',
    status: application.applicationStatus,
    deadline: '',
    applicationLink: `/applicant/applications/${application.id}`,
  };
}

async function applicantRecipient(application: AdmissionApplication, channel: 'EMAIL' | 'SMS' | 'WHATSAPP', transaction?: Transaction) {
  const account = application.admissionAccountId
    ? await AdmissionAccount.findByPk(application.admissionAccountId, { transaction })
    : null;
  const profile = (application.applicantProfile ?? {}) as Record<string, unknown>;
  const recipient = channel === 'EMAIL'
    ? account?.email ?? (typeof profile.email === 'string' ? profile.email : '')
    : account?.phone ?? (typeof profile.phone === 'string' ? profile.phone : '');
  const authProfile = application.admissionAccountId
    ? await ApplicantAuthProfile.findByPk(application.admissionAccountId, { transaction })
    : null;
  const preferences = authProfile?.profileData?.notificationPreferences as Record<string, boolean | undefined> | undefined;
  const optedIn = channel === 'EMAIL'
    ? preferences?.emailEnabled ?? true
    : preferences?.[preferenceKey[channel]] ?? false;
  return { account, recipient, optedIn };
}

async function createDelivery(input: {
  eventKey: string;
  ruleId: number | null;
  cycleId: number | null;
  applicationId: number | null;
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  recipient: string;
  subject: string | null;
  body: string;
  status?: 'SCHEDULED' | 'SKIPPED';
  reason?: string | null;
  nextAttemptAt?: Date;
  transaction?: Transaction;
}) {
  const [delivery] = await AdmissionCommunicationDelivery.findOrCreate({
    where: { eventKey: input.eventKey },
    defaults: {
      ...input,
      status: input.status ?? 'SCHEDULED',
      failureReason: input.reason ?? null,
      attempts: 0,
      nextAttemptAt: input.nextAttemptAt ?? new Date(),
    },
    transaction: input.transaction,
  });
  return delivery;
}

export async function dispatchApplicationCommunicationEvent(input: {
  application: AdmissionApplication;
  eventKey: string;
  eventType: string;
  extra?: Record<string, string>;
  transaction: Transaction;
}): Promise<{ configuredEmail: boolean }> {
  const cycleId = input.application.admissionSessionId;
  const rules = await AdmissionCommunicationRule.findAll({
    where: {
      eventType: input.eventType,
      isActive: true,
      [Op.or]: [{ cycleId }, { cycleId: null }],
    },
    transaction: input.transaction,
  });
  let configuredEmail = false;
  for (const rule of rules) {
    const template = await AdmissionCommunicationTemplate.findOne({
      where: { id: rule.templateId, isActive: true, channel: rule.channel },
      transaction: input.transaction,
    });
    if (!template) continue;
    if (rule.channel === 'EMAIL') configuredEmail = true;
    const { account, recipient, optedIn } = await applicantRecipient(input.application, rule.channel, input.transaction);
    if (!recipient) continue;
    const values = { ...applicationFields(input.application, account), ...input.extra };
    const rendered = renderTemplate(template, values);
    const optedInForDelivery = communicationAllowed({ essential: rule.essential, optedIn });
    const now = new Date();
    let nextAttemptAt = new Date(now.getTime() + rule.delayMinutes * 60_000);
    if (rule.quietHoursStart && rule.quietHoursEnd) {
      nextAttemptAt = nextOutsideQuietHours({
        now: nextAttemptAt,
        start: rule.quietHoursStart,
        end: rule.quietHoursEnd,
        timeZone: rule.timeZone,
      });
    }
    await createDelivery({
      eventKey: `${input.eventKey}:${rule.id}`,
      ruleId: rule.id,
      cycleId,
      applicationId: input.application.id,
      channel: rule.channel,
      recipient,
      subject: rendered.subject,
      body: rendered.body,
      status: optedInForDelivery ? 'SCHEDULED' : 'SKIPPED',
      reason: optedInForDelivery ? null : 'Applicant opted out of non-essential communication.',
      nextAttemptAt,
      transaction: input.transaction,
    });
  }
  return { configuredEmail };
}

export async function saveCommunicationTemplate(input: {
  code: string;
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  language: string;
  subject?: string | null;
  body: string;
  actorId: number;
}) {
  const code = input.code.trim().toUpperCase();
  const language = input.language.trim().toLowerCase();
  if (!code || !input.body.trim()) throw new AdmissionCommunicationsError(422, 'Template code and body are required.');
  const latest = await AdmissionCommunicationTemplate.findOne({
    where: { code, channel: input.channel, language },
    order: [['version', 'DESC']],
  });
  const version = (latest?.version ?? 0) + 1;
  return sequelize.transaction(async (transaction) => {
    if (latest) await latest.update({ isActive: false, updatedBy: input.actorId }, { transaction });
    const template = await AdmissionCommunicationTemplate.create({
      code,
      channel: input.channel,
      language,
      version,
      subject: input.subject?.trim() || null,
      body: input.body.trim(),
      isActive: true,
      createdBy: input.actorId,
      updatedBy: input.actorId,
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_COMMUNICATION_TEMPLATE_VERSIONED', 'AdmissionCommunicationTemplate', template.id, { code, channel: input.channel, version }, transaction);
    return template;
  });
}

export async function saveCommunicationRule(input: {
  id?: number;
  cycleId: number | null;
  eventType: string;
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  templateId: number;
  delayMinutes: number;
  essential: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timeZone: string;
  actorId: number;
}) {
  if (!eventTypes.includes(input.eventType as (typeof eventTypes)[number])) {
    throw new AdmissionCommunicationsError(422, 'Unsupported communication event type.');
  }
  if ((input.quietHoursStart == null) !== (input.quietHoursEnd == null)) {
    throw new AdmissionCommunicationsError(422, 'Set both quiet-hours endpoints or neither.');
  }
  try { new Intl.DateTimeFormat('en', { timeZone: input.timeZone }).format(new Date()); } catch {
    throw new AdmissionCommunicationsError(422, 'Invalid IANA time zone.');
  }
  return sequelize.transaction(async (transaction) => {
    const template = await AdmissionCommunicationTemplate.findByPk(input.templateId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!template || template.channel !== input.channel || !template.isActive) {
      throw new AdmissionCommunicationsError(422, 'Select an active template for the configured channel.');
    }
    const record = input.id
      ? await AdmissionCommunicationRule.findByPk(input.id, { transaction, lock: transaction.LOCK.UPDATE })
      : null;
    if (input.id && !record) throw new AdmissionCommunicationsError(404, 'Communication trigger not found.');
    const values = {
      cycleId: input.cycleId,
      eventType: input.eventType,
      channel: input.channel,
      templateId: input.templateId,
      delayMinutes: input.delayMinutes,
      essential: input.essential,
      quietHoursStart: input.quietHoursStart,
      quietHoursEnd: input.quietHoursEnd,
      timeZone: input.timeZone,
      isActive: true,
      updatedBy: input.actorId,
    };
    const saved = record
      ? await record.update(values, { transaction })
      : await AdmissionCommunicationRule.create({ ...values, createdBy: input.actorId }, { transaction });
    await audit(input.actorId, 'ADMISSION_COMMUNICATION_RULE_SAVED', 'AdmissionCommunicationRule', saved.id, { eventType: input.eventType, channel: input.channel }, transaction);
    return saved;
  });
}

export async function listCommunicationDeliveries(input: { page: number; pageSize: number; status?: string; cycleId?: number; channel?: string }) {
  const result = await AdmissionCommunicationDelivery.findAndCountAll({
    where: {
      ...(input.status ? { status: input.status } : {}),
      ...(input.cycleId ? { cycleId: input.cycleId } : {}),
      ...(input.channel ? { channel: input.channel } : {}),
    },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function queueDueCommunicationDeliveries(transaction: Transaction): Promise<number> {
  const rows = await AdmissionCommunicationDelivery.findAll({
    where: { status: 'SCHEDULED', nextAttemptAt: { [Op.lte]: new Date() }, attempts: { [Op.lt]: 5 } },
    order: [['nextAttemptAt', 'ASC'], ['id', 'ASC']],
    limit: 100,
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  let queued = 0;
  for (const delivery of rows) {
    const now = new Date();
    const rateWindowStart = new Date(now.getTime() - 60 * 60 * 1000);
    const recentDeliveries = await AdmissionCommunicationDelivery.count({
      where: {
        channel: delivery.channel,
        recipient: delivery.recipient,
        status: { [Op.in]: ['QUEUED', 'SENT'] },
        createdAt: { [Op.gte]: rateWindowStart },
      },
      transaction,
    });
    if (recentDeliveries >= 5) {
      await delivery.update({ nextAttemptAt: new Date(now.getTime() + 15 * 60 * 1000) }, { transaction });
      continue;
    }
    if (delivery.channel !== 'EMAIL') {
      await delivery.update({
        status: 'FAILED',
        attempts: 5,
        failureReason: `No ${delivery.channel} Integration provider is configured.`,
      }, { transaction });
      continue;
    }
    const outboxEventKey = `admission-communication:${delivery.eventKey}`;
    await queueAdmissionEmail({
      eventKey: outboxEventKey,
      recipient: delivery.recipient,
      subject: delivery.subject ?? 'Admissions update',
      body: delivery.body,
      transaction,
    });
    const outbox = await AdmissionEmailOutbox.findOne({ where: { eventKey: outboxEventKey }, transaction });
    await delivery.update({
      status: 'QUEUED',
      providerReference: outbox ? `EMAIL_OUTBOX:${outbox.id}` : null,
      attempts: delivery.attempts + 1,
      failureReason: null,
    }, { transaction });
    queued += 1;
  }
  return queued;
}

export async function retryCommunicationDelivery(id: number, actorId: number, transaction: Transaction) {
  const delivery = await AdmissionCommunicationDelivery.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!delivery) throw new AdmissionCommunicationsError(404, 'Communication delivery not found.');
  if (delivery.status !== 'FAILED' || delivery.channel !== 'EMAIL') {
    throw new AdmissionCommunicationsError(409, 'Only failed deliveries with a configured provider can be retried.');
  }
  const outboxId = delivery.providerReference?.startsWith('EMAIL_OUTBOX:')
    ? Number(delivery.providerReference.slice('EMAIL_OUTBOX:'.length))
    : null;
  if (outboxId && Number.isSafeInteger(outboxId)) {
    const outbox = await AdmissionEmailOutbox.findByPk(outboxId, { transaction, lock: transaction.LOCK.UPDATE });
    if (outbox) await outbox.update({ status: 'PENDING', attempts: 0, lastError: null, nextAttemptAt: new Date() }, { transaction });
  }
  await delivery.update({ status: 'SCHEDULED', attempts: 0, failureReason: null, nextAttemptAt: new Date() }, { transaction });
  await audit(actorId, 'ADMISSION_COMMUNICATION_RETRY_QUEUED', 'AdmissionCommunicationDelivery', id, {}, transaction);
  return delivery;
}

export async function previewBulkCommunication(input: {
  cycleId: number | null;
  templateId: number;
  applicationStatuses: string[];
  programOfferingIds: number[];
  requestedBy: number;
}) {
  const template = await AdmissionCommunicationTemplate.findByPk(input.templateId);
  if (!template || !template.isActive) throw new AdmissionCommunicationsError(404, 'Active communication template not found.');
  const applications = await AdmissionApplication.findAll({
    where: {
      ...(input.cycleId ? { admissionSessionId: input.cycleId } : {}),
      ...(input.applicationStatuses.length ? { applicationStatus: { [Op.in]: input.applicationStatuses } } : {}),
      ...(input.programOfferingIds.length ? { programAdmissionSessionId: { [Op.in]: input.programOfferingIds } } : {}),
    },
    attributes: ['id'],
    order: [['id', 'ASC']],
    limit: 5001,
  });
  if (applications.length > 5000) throw new AdmissionCommunicationsError(422, 'Bulk message segments are limited to 5,000 applications.');
  return sequelize.transaction(async (transaction) => {
    const bulk = await AdmissionBulkMessage.create({
      cycleId: input.cycleId,
      templateId: template.id,
      segment: { applicationStatuses: input.applicationStatuses, programOfferingIds: input.programOfferingIds },
      recipientApplicationIds: applications.map((application) => Number(application.id)),
      previewCount: applications.length,
      status: 'PENDING_APPROVAL',
      requestedBy: input.requestedBy,
    }, { transaction });
    await audit(input.requestedBy, 'ADMISSION_BULK_MESSAGE_PREVIEWED', 'AdmissionBulkMessage', bulk.id, { count: applications.length, templateId: template.id }, transaction);
    return { bulkMessage: bulk, recipientCount: applications.length };
  });
}

export async function decideBulkCommunication(input: {
  id: number;
  decision: 'APPROVE' | 'REJECT';
  note?: string;
  actorId: number;
  transaction: Transaction;
}) {
  const bulk = await AdmissionBulkMessage.findByPk(input.id, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!bulk) throw new AdmissionCommunicationsError(404, 'Bulk message request not found.');
  if (bulk.status !== 'PENDING_APPROVAL') throw new AdmissionCommunicationsError(409, 'Bulk message request is no longer pending approval.');
  if (bulk.requestedBy === input.actorId) throw new AdmissionCommunicationsError(403, 'Bulk message approval requires a different reviewer.');
  if (input.decision === 'REJECT') {
    if (!input.note?.trim()) throw new AdmissionCommunicationsError(422, 'A reason is required to reject a bulk message.');
    await bulk.update({ status: 'REJECTED', approvedBy: input.actorId, approvedAt: new Date(), decisionNote: input.note.trim() }, { transaction: input.transaction });
  } else {
    const template = await AdmissionCommunicationTemplate.findByPk(bulk.templateId, { transaction: input.transaction });
    if (!template || !template.isActive) throw new AdmissionCommunicationsError(409, 'The bulk message template is no longer active.');
    const applicationIds = Array.isArray(bulk.recipientApplicationIds) ? bulk.recipientApplicationIds : [];
    for (const applicationId of applicationIds) {
      const application = await AdmissionApplication.findByPk(applicationId, { transaction: input.transaction });
      if (!application) continue;
      const { account, recipient, optedIn } = await applicantRecipient(application, template.channel, input.transaction);
      if (!recipient) continue;
      const rendered = renderTemplate(template, applicationFields(application, account));
      const canSend = communicationAllowed({ essential: false, optedIn });
      await createDelivery({
        eventKey: `bulk:${bulk.id}:application:${application.id}`,
        ruleId: null,
        cycleId: bulk.cycleId,
        applicationId: application.id,
        channel: template.channel,
        recipient,
        subject: rendered.subject,
        body: rendered.body,
        status: canSend ? 'SCHEDULED' : 'SKIPPED',
        reason: canSend ? null : 'Applicant opted out of non-essential communication.',
        transaction: input.transaction,
      });
    }
    await bulk.update({ status: 'QUEUED', approvedBy: input.actorId, approvedAt: new Date(), decisionNote: input.note?.trim() ?? null }, { transaction: input.transaction });
  }
  await audit(input.actorId, `ADMISSION_BULK_MESSAGE_${input.decision}`, 'AdmissionBulkMessage', bulk.id, {}, input.transaction);
  return bulk;
}

export async function createAppointmentSlot(input: {
  cycleId: number | null;
  counselorEmployeeId: number;
  appointmentType: 'COUNSELING' | 'CAMPUS_VISIT';
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  location?: string | null;
  actorId: number;
}) {
  if (input.startsAt <= new Date() || input.endsAt <= input.startsAt || !Number.isInteger(input.capacity) || input.capacity < 1) {
    throw new AdmissionCommunicationsError(422, 'Choose a future time range and a positive integer capacity.');
  }
  const counselor = await HrEmployee.findOne({ where: { id: input.counselorEmployeeId, status: 'ACTIVE' }, attributes: ['id'] });
  if (!counselor) throw new AdmissionCommunicationsError(422, 'Counselor must be an active HR employee.');
  return sequelize.transaction(async (transaction) => {
    const overlap = await AdmissionAppointmentSlot.findOne({
      where: {
        counselorEmployeeId: input.counselorEmployeeId,
        status: 'OPEN',
        startsAt: { [Op.lt]: input.endsAt },
        endsAt: { [Op.gt]: input.startsAt },
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (overlap) throw new AdmissionCommunicationsError(409, 'Counselor already has an overlapping open appointment slot.');
    const slot = await AdmissionAppointmentSlot.create({
      ...input,
      location: input.location?.trim() || null,
      status: 'OPEN',
      createdBy: input.actorId,
      updatedBy: input.actorId,
    }, { transaction });
    await audit(input.actorId, 'ADMISSION_APPOINTMENT_SLOT_CREATED', 'AdmissionAppointmentSlot', slot.id, { startsAt: input.startsAt.toISOString(), endsAt: input.endsAt.toISOString() }, transaction);
    return slot;
  });
}

export async function listPublicAppointmentSlots(input: { cycleId?: number; appointmentType?: 'COUNSELING' | 'CAMPUS_VISIT'; from?: Date; to?: Date }) {
  const slots = await AdmissionAppointmentSlot.findAll({
    where: {
      status: 'OPEN',
      startsAt: { [Op.gte]: input.from ?? new Date(), ...(input.to ? { [Op.lte]: input.to } : {}) },
      ...(input.cycleId ? { cycleId: input.cycleId } : {}),
      ...(input.appointmentType ? { appointmentType: input.appointmentType } : {}),
    },
    attributes: ['id', 'cycleId', 'appointmentType', 'startsAt', 'endsAt', 'capacity', 'location', 'counselorEmployeeId'],
    order: [['startsAt', 'ASC']],
    limit: 200,
  });
  const result = [];
  for (const slot of slots) {
    const bookedCount = await AdmissionAppointmentBooking.count({ where: { slotId: slot.id, status: 'BOOKED' } });
    if (bookedCount >= slot.capacity) continue;
    const counselor = await HrEmployee.findByPk(slot.counselorEmployeeId, { attributes: ['id', 'fullName'] });
    result.push({
      id: slot.id,
      cycleId: slot.cycleId,
      appointmentType: slot.appointmentType,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      remainingCapacity: slot.capacity - bookedCount,
      location: slot.location,
      counselorName: counselor?.fullName ?? null,
    });
  }
  return result;
}

export async function bookAdmissionAppointment(input: {
  slotId: number;
  admissionAccountId?: number | null;
  applicationId?: number | null;
  leadId?: number | null;
  guest?: { name: string; email: string; phone?: string | null; cycleId?: number | null; referralCode?: string | null; consent: boolean };
}) {
  return sequelize.transaction(async (transaction) => {
    const slot = await AdmissionAppointmentSlot.findByPk(input.slotId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!slot || slot.status !== 'OPEN' || slot.startsAt <= new Date()) throw new AdmissionCommunicationsError(404, 'Appointment slot is no longer available.');
    const accountId = input.admissionAccountId ?? null;
    let leadId = input.leadId ?? null;
    const applicationId = input.applicationId ?? null;
    let name = input.guest?.name.trim() ?? '';
    let email = input.guest?.email.trim().toLowerCase() ?? '';
    let phone = input.guest?.phone?.trim() ?? null;
    if (accountId) {
      const account = await AdmissionAccount.findByPk(accountId, { transaction });
      if (!account) throw new AdmissionCommunicationsError(404, 'Applicant account not found.');
      name = account.name;
      email = account.email;
      phone = account.phone;
      if (applicationId) {
        const application = await AdmissionApplication.findOne({ where: { id: applicationId, admissionAccountId: accountId }, transaction });
        if (!application) throw new AdmissionCommunicationsError(404, 'Application not found.');
        if (slot.cycleId && application.admissionSessionId !== slot.cycleId) {
          throw new AdmissionCommunicationsError(422, 'Appointment slot and application belong to different admission cycles.');
        }
      }
    } else {
      if (!input.guest?.consent) throw new AdmissionCommunicationsError(422, 'Consent is required to book as a lead.');
      if (leadId) {
        const lead = await AdmissionInquiry.findByPk(leadId, { transaction, lock: transaction.LOCK.UPDATE });
        if (!lead) throw new AdmissionCommunicationsError(404, 'Lead not found.');
        name = lead.fullName;
        email = String(lead.email ?? '').toLowerCase();
        phone = lead.phone ?? null;
      } else {
        const leadResult = await createOrDedupeLead({
          name,
          email,
          phone,
          cycleId: input.guest.cycleId ?? slot.cycleId,
          source: 'WEBSITE',
          consent: true,
          referralCode: input.guest.referralCode,
          message: `Appointment booking request (${slot.appointmentType}).`,
        }, transaction);
        leadId = Number(leadResult.lead.id);
      }
    }
    if (!email) throw new AdmissionCommunicationsError(422, 'A verified email address is required for appointment booking.');
    const existing = await AdmissionAppointmentBooking.findOne({
      where: { slotId: slot.id, contactEmail: email, status: 'BOOKED' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) throw new AdmissionCommunicationsError(409, 'This applicant already has a booking for the selected slot.');
    const bookedCount = await AdmissionAppointmentBooking.count({ where: { slotId: slot.id, status: 'BOOKED' }, transaction });
    if (!appointmentHasCapacity(slot.capacity, bookedCount)) throw new AdmissionCommunicationsError(409, 'Appointment slot is fully booked.');
    const booking = await AdmissionAppointmentBooking.create({
      slotId: slot.id,
      admissionAccountId: accountId,
      leadId,
      applicationId,
      contactName: name,
      contactEmail: email,
      contactPhone: phone,
      status: 'BOOKED',
    }, { transaction });
    await AdmissionConsentRecord.create({
      admissionAccountId: accountId,
      applicationId,
      leadId,
      purpose: 'APPOINTMENT_REMINDERS',
      textVersion: 'admissions_appointments_v1',
      consented: true,
      channel: 'EMAIL',
      capturedAt: new Date(),
      metadata: { bookingId: booking.id },
    }, { transaction });
    await createDelivery({
      eventKey: `admission-appointment-confirmation:${booking.id}`,
      ruleId: null,
      cycleId: slot.cycleId,
      applicationId,
      channel: 'EMAIL',
      recipient: email,
      subject: 'Admission appointment confirmed',
      body: `Your ${slot.appointmentType.toLowerCase().replace('_', ' ')} is booked for ${slot.startsAt.toISOString()} at ${slot.location ?? 'the university campus'}.`,
      transaction,
    });
    await audit(accountId, 'ADMISSION_APPOINTMENT_BOOKED', 'AdmissionAppointmentBooking', booking.id, { slotId: slot.id }, transaction);
    return booking;
  });
}

export async function updateAppointmentBooking(input: {
  id: number;
  status?: 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  outcome?: string | null;
  notes?: string | null;
  actorId: number;
  transaction: Transaction;
}) {
  const booking = await AdmissionAppointmentBooking.findByPk(input.id, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!booking) throw new AdmissionCommunicationsError(404, 'Appointment booking not found.');
  if (booking.status !== 'BOOKED') throw new AdmissionCommunicationsError(409, 'Appointment booking has already been closed.');
  if (input.status === 'CANCELLED') {
    const slot = await AdmissionAppointmentSlot.findByPk(booking.slotId, { transaction: input.transaction });
    if (!slot) throw new AdmissionCommunicationsError(404, 'Appointment slot not found.');
    if (slot.startsAt <= new Date()) throw new AdmissionCommunicationsError(409, 'A past appointment cannot be cancelled.');
  }
  await booking.update({
    ...(input.status ? { status: input.status } : {}),
    ...(input.outcome !== undefined ? { outcome: input.outcome?.trim() || null } : {}),
    ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
    updatedBy: input.actorId,
  }, { transaction: input.transaction });
  await audit(input.actorId, 'ADMISSION_APPOINTMENT_BOOKING_UPDATED', 'AdmissionAppointmentBooking', booking.id, { status: booking.status }, input.transaction);
  return booking;
}

export async function queueAppointmentReminders(transaction: Transaction): Promise<number> {
  const now = new Date();
  const dueBy = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const slots = await AdmissionAppointmentSlot.findAll({
    where: { status: 'OPEN', startsAt: { [Op.gt]: now, [Op.lte]: dueBy } },
    attributes: ['id', 'cycleId', 'startsAt', 'location', 'appointmentType'],
    transaction,
  });
  const bookings = await AdmissionAppointmentBooking.findAll({
    where: { status: 'BOOKED', slotId: { [Op.in]: slots.map((slot) => slot.id) } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  const slotById = new Map(slots.map((slot) => [Number(slot.id), slot]));
  for (const booking of bookings) {
    const slot = slotById.get(booking.slotId);
    if (!slot) continue;
    const authProfile = booking.admissionAccountId
      ? await ApplicantAuthProfile.findByPk(booking.admissionAccountId, { transaction })
      : null;
    const preferences = authProfile?.profileData?.notificationPreferences as Record<string, boolean | undefined> | undefined;
    const canSend = communicationAllowed({ essential: false, optedIn: preferences?.emailEnabled ?? true });
    await createDelivery({
      eventKey: `admission-appointment-reminder:${booking.id}`,
      ruleId: null,
      cycleId: slot.get('cycleId') as number | null,
      applicationId: booking.applicationId,
      channel: 'EMAIL',
      recipient: booking.contactEmail,
      subject: 'Reminder: admission appointment tomorrow',
      body: `Reminder: your admission appointment is scheduled for ${slot.startsAt.toISOString()} at ${slot.location ?? 'the university campus'}.`,
      status: canSend ? 'SCHEDULED' : 'SKIPPED',
      reason: canSend ? null : 'Applicant opted out of non-essential email communication.',
      transaction,
    });
  }
  return bookings.length;
}

export async function queueUpcomingCommunicationTriggers(transaction: Transaction): Promise<number> {
  const now = new Date();
  const dueBy = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  let queued = 0;
  const offers = await AdmissionOffer.findAll({
    where: { status: { [Op.in]: ['ISSUED', 'ACCEPTED_PENDING_FEE', 'ACCEPTED'] }, expiresAt: { [Op.gt]: now, [Op.lte]: dueBy } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  for (const offer of offers) {
    const application = await AdmissionApplication.findByPk(offer.applicationId, { transaction });
    if (!application) continue;
    await dispatchApplicationCommunicationEvent({
      application,
      eventKey: `offer-expiring:${offer.id}`,
      eventType: 'OFFER_EXPIRING',
      extra: { deadline: new Date(offer.expiresAt).toISOString() },
      transaction,
    });
    queued += 1;
  }
  const conditions = await AdmissionCondition.findAll({
    where: { status: { [Op.in]: ['PENDING', 'SUBMITTED'] }, deadline: { [Op.gt]: now, [Op.lte]: dueBy } },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  for (const condition of conditions) {
    const application = await AdmissionApplication.findByPk(Number(condition.applicationId), { transaction });
    if (!application) continue;
    await dispatchApplicationCommunicationEvent({
      application,
      eventKey: `condition-due:${Number(condition.id)}`,
      eventType: 'CONDITION_DUE',
      extra: { deadline: String(condition.deadline) },
      transaction,
    });
    queued += 1;
  }
  return queued;
}

export async function processAdmissionCommunicationQueue(): Promise<{ queued: number; reminders: number; triggers: number }> {
  return sequelize.transaction(async (transaction) => {
    const triggers = await queueUpcomingCommunicationTriggers(transaction);
    const reminders = await queueAppointmentReminders(transaction);
    const queued = await queueDueCommunicationDeliveries(transaction);
    return { queued, reminders, triggers };
  });
}

export async function recordApplicantConsent(input: {
  accountId: number;
  applicationId?: number | null;
  purpose: string;
  textVersion: string;
  consented: boolean;
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP' | 'IN_APP';
}) {
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findByPk(input.accountId, { transaction, lock: transaction.LOCK.UPDATE });
    const profile = await ApplicantAuthProfile.findByPk(input.accountId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!account || !profile) throw new AdmissionCommunicationsError(404, 'Applicant account not found.');
    if (input.applicationId && !await AdmissionApplication.findOne({
      where: { id: input.applicationId, admissionAccountId: input.accountId },
      transaction,
    })) throw new AdmissionCommunicationsError(404, 'Application not found.');
    const consent = await AdmissionConsentRecord.create({
      admissionAccountId: input.accountId,
      applicationId: input.applicationId ?? null,
      purpose: input.purpose.trim().toUpperCase(),
      textVersion: input.textVersion.trim(),
      consented: input.consented,
      channel: input.channel,
      capturedAt: new Date(),
    }, { transaction });
    if (input.purpose === 'MARKETING_COMMUNICATIONS' && input.channel !== 'IN_APP') {
      const profileData = profile.profileData ?? {};
      const notificationPreferences = {
        ...profileData.notificationPreferences,
        ...(input.channel === 'EMAIL' ? { emailEnabled: input.consented }
          : input.channel === 'SMS' ? { smsEnabled: input.consented }
            : { whatsappEnabled: input.consented }),
      };
      await profile.update({ profileData: { ...profileData, notificationPreferences } }, { transaction });
    }
    await audit(account.userId ?? null, 'ADMISSION_CONSENT_RECORDED', 'AdmissionConsentRecord', consent.id, { purpose: input.purpose, channel: input.channel, consented: input.consented }, transaction);
    return consent;
  });
}

export async function listApplicantConsents(accountId: number) {
  return AdmissionConsentRecord.findAll({
    where: { admissionAccountId: accountId },
    attributes: ['id', 'applicationId', 'purpose', 'textVersion', 'consented', 'channel', 'capturedAt'],
    order: [['capturedAt', 'DESC'], ['id', 'DESC']],
  });
}

export async function requestApplicantPrivacyAction(accountId: number, requestType: 'EXPORT' | 'DELETE') {
  return sequelize.transaction(async (transaction) => {
    const account = await AdmissionAccount.findByPk(accountId, { transaction });
    if (!account) throw new AdmissionCommunicationsError(404, 'Applicant account not found.');
    const existing = await AdmissionPrivacyRequest.findOne({
      where: { admissionAccountId: accountId, requestType, status: 'PENDING' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (existing) return existing;
    return AdmissionPrivacyRequest.create({
      admissionAccountId: accountId,
      requestType,
      status: 'PENDING',
      requestedAt: new Date(),
    }, { transaction });
  });
}

export async function listApplicantPrivacyRequests(accountId: number) {
  return AdmissionPrivacyRequest.findAll({
    where: { admissionAccountId: accountId },
    attributes: ['id', 'requestType', 'status', 'requestedAt', 'decidedAt', 'decisionNote', 'completedAt'],
    order: [['requestedAt', 'DESC']],
  });
}

export async function applicantPrivacyExport(requestId: number, accountId: number) {
  const request = await AdmissionPrivacyRequest.findOne({
    where: { id: requestId, admissionAccountId: accountId, requestType: 'EXPORT', status: { [Op.in]: ['APPROVED', 'COMPLETED'] } },
  });
  if (!request) throw new AdmissionCommunicationsError(404, 'Approved data export request not found.');
  const [account, authProfile, applicant, applications, consents] = await Promise.all([
    AdmissionAccount.findByPk(accountId, { attributes: ['id', 'name', 'email', 'phone', 'createdAt'] }),
    ApplicantAuthProfile.findByPk(accountId, { attributes: ['nationalIdNumber', 'profileData', 'consentAcceptedAt', 'emailVerifiedAt', 'phoneVerifiedAt'] }),
    AdmissionApplicant.findOne({ where: { admissionAccountId: accountId } }),
    AdmissionApplication.findAll({ where: { admissionAccountId: accountId }, attributes: ['id', 'applicationNumber', 'admissionSessionId', 'programAdmissionSessionId', 'applicationStatus', 'applicantProfile', 'applicantGuardian', 'createdAt', 'submittedAt'] }),
    AdmissionConsentRecord.findAll({ where: { admissionAccountId: accountId }, attributes: ['purpose', 'textVersion', 'consented', 'channel', 'capturedAt'] }),
  ]);
  if (!account) throw new AdmissionCommunicationsError(404, 'Applicant account not found.');
  const applicationData = [];
  for (const application of applications) {
    const [records, documents, events] = await Promise.all([
      AcademicRecord.findAll({ where: { applicationId: application.id } }),
      ApplicationDocument.findAll({ where: { applicationId: application.id }, attributes: ['documentType', 'originalFilename', 'mimeType', 'fileSize', 'uploadedAt', 'verificationStatus'] }),
      AdmissionApplicationEvent.findAll({ where: { applicationId: application.id }, attributes: ['eventType', 'occurredAt'] }),
    ]);
    applicationData.push({ application, academicRecords: records, documents, events });
  }
  return { account, identity: applicant, profile: authProfile, applications: applicationData, consents };
}

async function anonymizeApplicantAccount(accountId: number, actorId: number | null, transaction: Transaction): Promise<void> {
  const account = await AdmissionAccount.findByPk(accountId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!account) throw new AdmissionCommunicationsError(404, 'Applicant account not found.');
  const applications = await AdmissionApplication.findAll({ where: { admissionAccountId: accountId }, transaction, lock: transaction.LOCK.UPDATE });
  if (applications.some((application) => !['REJECTED', 'WITHDRAWN'].includes(application.applicationStatus))) {
    throw new AdmissionCommunicationsError(409, 'Applicant data cannot be anonymized while an application is active or enrolled.');
  }
  const redacted = `former-applicant-${accountId}@redacted.invalid`;
  const displayName = `Former applicant ${accountId}`;
  const applicant = await AdmissionApplicant.findOne({ where: { admissionAccountId: accountId }, transaction, lock: transaction.LOCK.UPDATE });
  const relatedLeadIds = applicant
    ? (await AdmissionInquiry.findAll({ where: { applicantId: applicant.id }, attributes: ['id'], transaction })).map((lead) => Number(lead.id))
    : [];
  if (applicant) {
    await applicant.update({
      name: displayName,
      email: `former-record-${applicant.id}@redacted.invalid`,
      phone: null,
      nationalIdNumber: null,
      dateOfBirth: null,
      gender: null,
      nationality: null,
      address: null,
      guardianName: null,
      guardianPhone: null,
      guardianDetails: null,
    }, { transaction });
  }
  for (const application of applications) {
    const documents = await ApplicationDocument.findAll({ where: { applicationId: application.id }, transaction });
    for (const document of documents) {
      await document.update({
        isActive: false,
        filePath: 'REDACTED',
        originalFilename: 'REDACTED',
        verificationRemarks: null,
        hardCopyLocation: null,
      }, { transaction });
    }
    await AcademicRecord.destroy({ where: { applicationId: application.id }, transaction });
    await InternationalApplicantDetails.update({
      passportNumber: null,
      visaNumber: null,
      equivalenceCertificateNumber: null,
      sponsorName: null,
      notes: null,
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionEnglishProficiencyRecord.update({
      score: null,
      instructionLanguage: null,
      documentId: null,
      reviewNote: null,
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionForeignCertificateEvaluation.update({
      certificateNumber: 'REDACTED',
      issuingAuthority: 'REDACTED',
      certificateDocumentId: null,
      equivalenceDocumentId: null,
      reviewNote: null,
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionQuotaClaim.update({
      referenceRollNumber: null,
      employeeNumber: null,
      supportingDocumentId: null,
      verificationNote: null,
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionAccommodationRequest.update({
      details: null,
      reviewNote: null,
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionCommunicationDelivery.update({
      recipient: redacted,
      subject: null,
      body: 'REDACTED',
      failureReason: null,
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionApplicationEvent.update({
      note: null,
      metadata: {},
    }, { where: { applicationId: application.id }, transaction });
    await AdmissionStatusHistory.update({
      remarks: null,
    }, { where: { applicationId: application.id }, transaction });
    await application.update({ applicantProfile: { anonymized: true }, applicantGuardian: null }, { transaction });
  }
  await AdmissionInquiry.update(
    { fullName: displayName, email: redacted, phone: null, nationality: null, notes: null, referredBy: null },
    { where: { applicantId: applicant?.id ?? -1 }, transaction },
  );
  await AdmissionAppointmentBooking.update({
    contactName: displayName,
    contactEmail: redacted,
    contactPhone: null,
    outcome: null,
    notes: null,
  }, {
    where: {
      [Op.or]: [
        { admissionAccountId: accountId },
        ...(applications.length ? [{ applicationId: { [Op.in]: applications.map((application) => Number(application.id)) } }] : []),
        ...(relatedLeadIds.length ? [{ leadId: { [Op.in]: relatedLeadIds } }] : []),
      ],
    },
    transaction,
  });
  await ApplicantAuthSession.destroy({ where: { admissionAccountId: accountId }, transaction });
  await ApplicantAuthOtp.destroy({ where: { admissionAccountId: accountId }, transaction });
  await ApplicantAuthProfile.update({ nationalIdNumber: null, profileData: null, deletionRequestedAt: new Date() }, { where: { admissionAccountId: accountId }, transaction });
  await account.update({ name: displayName, email: redacted, phone: null, accountStatus: 'INACTIVE' }, { transaction });
  await User.update({ name: displayName, email: redacted, phone: null, isActive: false }, { where: { id: account.userId }, transaction });
  await audit(actorId, 'ADMISSION_APPLICANT_ANONYMIZED', 'AdmissionAccount', accountId, { applicationCount: applications.length }, transaction);
}

export async function decidePrivacyRequest(input: {
  id: number;
  decision: 'APPROVE' | 'REJECT';
  note?: string;
  actorId: number;
  transaction: Transaction;
}) {
  const request = await AdmissionPrivacyRequest.findByPk(input.id, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!request) throw new AdmissionCommunicationsError(404, 'Privacy request not found.');
  if (request.status !== 'PENDING') throw new AdmissionCommunicationsError(409, 'Privacy request is no longer pending.');
  if (input.decision === 'REJECT') {
    if (!input.note?.trim()) throw new AdmissionCommunicationsError(422, 'A reason is required to reject a privacy request.');
    await request.update({ status: 'REJECTED', decidedBy: input.actorId, decidedAt: new Date(), decisionNote: input.note.trim() }, { transaction: input.transaction });
  } else if (request.requestType === 'DELETE') {
    await anonymizeApplicantAccount(request.admissionAccountId, input.actorId, input.transaction);
    await request.update({ status: 'COMPLETED', decidedBy: input.actorId, decidedAt: new Date(), completedAt: new Date(), decisionNote: input.note?.trim() ?? null }, { transaction: input.transaction });
  } else {
    await request.update({ status: 'APPROVED', decidedBy: input.actorId, decidedAt: new Date(), decisionNote: input.note?.trim() ?? null }, { transaction: input.transaction });
  }
  await audit(input.actorId, `ADMISSION_PRIVACY_REQUEST_${input.decision}`, 'AdmissionPrivacyRequest', request.id, { requestType: request.requestType }, input.transaction);
  return request;
}

export async function listPrivacyRequests(input: { page: number; pageSize: number; status?: string }) {
  const result = await AdmissionPrivacyRequest.findAndCountAll({
    where: input.status ? { status: input.status } : {},
    order: [['requestedAt', 'ASC'], ['id', 'ASC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function saveRetentionRule(input: {
  status: 'REJECTED' | 'WITHDRAWN';
  retentionDays: number;
  isActive: boolean;
  actorId: number;
}) {
  if (!Number.isInteger(input.retentionDays) || input.retentionDays < 1) {
    throw new AdmissionCommunicationsError(422, 'Retention period must be a positive number of days.');
  }
  return sequelize.transaction(async (transaction) => {
    const [rule] = await AdmissionRetentionRule.findOrCreate({
      where: { applicantStatus: input.status },
      defaults: { applicantStatus: input.status, retentionDays: input.retentionDays, isActive: input.isActive, updatedBy: input.actorId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!rule.isNewRecord) await rule.update({ retentionDays: input.retentionDays, isActive: input.isActive, updatedBy: input.actorId }, { transaction });
    await audit(input.actorId, 'ADMISSION_RETENTION_RULE_SAVED', 'AdmissionRetentionRule', rule.id, { status: input.status, retentionDays: input.retentionDays }, transaction);
    return rule;
  });
}

async function retentionCandidates(now: Date, transaction?: Transaction): Promise<Array<{ accountId: number; applicationId: number; status: 'REJECTED' | 'WITHDRAWN' }>> {
  const rules = await AdmissionRetentionRule.findAll({ where: { isActive: true }, transaction });
  const candidates: Array<{ accountId: number; applicationId: number; status: 'REJECTED' | 'WITHDRAWN' }> = [];
  for (const rule of rules) {
    const applications = await AdmissionApplication.findAll({
      where: { applicationStatus: rule.applicantStatus, admissionAccountId: { [Op.ne]: null } },
      attributes: ['id', 'admissionAccountId', 'applicationStatus'],
      transaction,
    });
    for (const application of applications) {
      const history = await AdmissionStatusHistory.findOne({
        where: { applicationId: application.id, newStatus: rule.applicantStatus },
        order: [['changedAt', 'DESC']],
        transaction,
      });
      const changedAt = history ? new Date(String(history.get('changedAt'))) : null;
      if (history && changedAt && retentionEligible({
        status: rule.applicantStatus,
        statusChangedAt: changedAt,
        now,
        retentionDays: rule.retentionDays,
      })) {
        candidates.push({ accountId: Number(application.admissionAccountId), applicationId: Number(application.id), status: rule.applicantStatus });
      }
    }
  }
  const byAccount = new Map<number, typeof candidates>();
  for (const candidate of candidates) byAccount.set(candidate.accountId, [...(byAccount.get(candidate.accountId) ?? []), candidate]);
  const eligible: typeof candidates = [];
  for (const [accountId, accountApplications] of byAccount) {
    const account = await AdmissionAccount.findByPk(accountId, { attributes: ['id', 'email'], transaction });
    if (!account || account.email.endsWith('@redacted.invalid')) continue;
    const allApplications = await AdmissionApplication.findAll({
      where: { admissionAccountId: accountId },
      attributes: ['id', 'applicationStatus'],
      transaction,
    });
    if (allApplications.every((application) => ['REJECTED', 'WITHDRAWN'].includes(application.applicationStatus))
      && accountApplications.length === allApplications.length) eligible.push(...accountApplications);
  }
  return eligible;
}

export async function previewRetentionRun(now = new Date()) {
  const candidates = await retentionCandidates(now);
  const candidateAccountIds = retentionAccountIds(candidates.map((candidate) => candidate.accountId));
  return { candidateAccountIds, count: candidateAccountIds.length, dryRun: true };
}

export async function runRetention(now = new Date(), actorId: number) {
  return sequelize.transaction(async (transaction) => {
    const candidates = await retentionCandidates(now, transaction);
    const accountIds = retentionAccountIds(candidates.map((candidate) => candidate.accountId));
    for (const accountId of accountIds) await anonymizeApplicantAccount(accountId, actorId, transaction);
    await audit(actorId, 'ADMISSION_RETENTION_RUN_COMPLETED', 'AdmissionRetentionRule', 0, { accountCount: accountIds.length }, transaction);
    return { anonymizedAccountIds: accountIds, count: accountIds.length, dryRun: false };
  });
}

