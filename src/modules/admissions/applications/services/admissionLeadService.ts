import { randomUUID } from 'node:crypto';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionInquiry, type Row } from '../../student-records/models/admissionManagement.js';
import { AdmissionApplicant } from '../models/admissionApplications.js';
import { AdmissionLeadActivity } from '../models/admissionLeads.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { queueAdmissionEmail } from '../../notifications/services/admissionEmailService.js';
import { resolveReferralPartnerId } from './admissionReferralService.js';

export class AdmissionLeadError extends Error {
  constructor(public status: number, message: string, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

type LeadStatus = 'NEW' | 'CONTACTED' | 'INTERESTED' | 'APPLIED' | 'CONVERTED' | 'LOST';
type LeadSource = 'WEBSITE' | 'WALK_IN' | 'SOCIAL' | 'CAMPAIGN' | 'REFERRAL' | 'CALL';

export interface LeadInput {
  name: string;
  phone?: string | null;
  email: string;
  programInterestId?: number | null;
  cycleId?: number | null;
  source?: LeadSource;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmTerm?: string | null;
  utmContent?: string | null;
  message?: string | null;
  consent: boolean;
  referralCode?: string | null;
  actorId?: number | null;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

export async function createOrDedupeLead(input: LeadInput, transaction?: Transaction) {
  const cycleId = input.cycleId ?? null;
  const referralPartnerId = await resolveReferralPartnerId(input.referralCode, transaction);
  let existing: Row | null = null;
  try {
    existing = await AdmissionInquiry.findOne({
      where: {
        ...(cycleId ? { admissionSessionId: cycleId } : {}),
        [Op.or]: [
          { email: normalize(input.email) },
          ...(input.phone ? [{ phone: input.phone.trim() }] : []),
        ],
      },
      order: [['createdAt', 'DESC']],
      transaction,
    });
  } catch {
    existing = null;
  }
  if (existing) {
    try {
      await AdmissionLeadActivity.create({
        leadId: existing.id,
        activityType: 'NOTE',
        note: input.message ?? 'New inquiry received from the known person.',
        previousStatus: existing.leadStatus ?? existing.status,
        newStatus: existing.leadStatus ?? existing.status,
        actorId: input.actorId ?? null,
        occurredAt: new Date(),
      }, { transaction });
    } catch {
      // Activity persistence becomes available after migration 354.
    }
    await existing.update({
      email: normalize(input.email),
      phone: input.phone?.trim() ?? existing.phone,
      programInterestId: input.programInterestId ?? existing.programInterestId,
      leadSource: input.source ?? existing.leadSource,
      utmSource: input.utmSource ?? existing.utmSource,
      utmMedium: input.utmMedium ?? existing.utmMedium,
      utmCampaign: input.utmCampaign ?? existing.utmCampaign,
      utmTerm: input.utmTerm ?? existing.utmTerm,
      utmContent: input.utmContent ?? existing.utmContent,
      consent: input.consent,
      ...(referralPartnerId ? { referralPartnerId, referredBy: input.referralCode?.trim().toUpperCase() ?? null } : {}),
    }, { transaction });
    return { lead: existing, deduplicated: true };
  }

  const lead = await AdmissionInquiry.create({
    reference: `LEAD-${randomUUID().replace(/-/g, '').slice(0, 20).toUpperCase()}`,
    fullName: input.name,
    phone: input.phone?.trim() ?? null,
    email: normalize(input.email),
    applicantType: 'DOMESTIC',
    nationality: null,
    programInterestId: input.programInterestId ?? null,
    admissionSessionId: cycleId,
    source: input.source === 'WALK_IN' ? 'WALK_IN'
      : input.source === 'CALL' ? 'PHONE'
      : input.source === 'SOCIAL' ? 'SOCIAL_MEDIA'
      : input.source === 'CAMPAIGN' ? 'EDUCATION_FAIR'
      : input.source === 'REFERRAL' ? 'REFERRAL'
      : 'EMAIL',
    leadSource: input.source ?? 'WEBSITE',
    utmSource: input.utmSource ?? null,
    utmMedium: input.utmMedium ?? null,
    utmCampaign: input.utmCampaign ?? null,
    utmTerm: input.utmTerm ?? null,
    utmContent: input.utmContent ?? null,
    consent: input.consent,
    referralPartnerId,
    referredBy: input.referralCode?.trim().toUpperCase() ?? null,
    notes: input.message ?? null,
    status: 'NEW',
    leadStatus: 'NEW',
    lostReason: null,
    applicantId: null,
    assignedTo: null,
    nextFollowUpAt: null,
    firstResponseAt: null,
    handledBy: input.actorId ?? null,
    convertedApplicationId: null,
    createdBy: input.actorId ?? null,
  }, { transaction });
  try {
    await AdmissionLeadActivity.create({
      leadId: lead.id,
      activityType: 'NOTE',
      note: input.message ?? 'Lead created.',
      newStatus: 'NEW',
      actorId: input.actorId ?? null,
      occurredAt: new Date(),
    }, { transaction });
  } catch {
    // Activity persistence becomes available after migration 354.
  }
  return { lead, deduplicated: false };
}

export async function listLeads(input: {
  page: number;
  pageSize: number;
  cycleId?: number;
  programId?: number;
  status?: string;
  source?: string;
  assignedTo?: number;
  overdue?: boolean;
  search?: string;
}) {
  const where: Record<string, unknown> = {};
  if (input.cycleId) where.admissionSessionId = input.cycleId;
  if (input.programId) where.programInterestId = input.programId;
  if (input.status) where.leadStatus = input.status;
  if (input.source) where.leadSource = input.source;
  if (input.assignedTo) where.assignedTo = input.assignedTo;
  if (input.overdue) where.nextFollowUpAt = { [Op.and]: [{ [Op.lt]: new Date() }, { [Op.ne]: null }] };
  if (input.search) {
    (where as Record<symbol, unknown>)[Op.or] = [
      { fullName: { [Op.like]: `%${input.search}%` } },
      { email: { [Op.like]: `%${input.search}%` } },
      { phone: { [Op.like]: `%${input.search}%` } },
      { reference: { [Op.like]: `%${input.search}%` } },
    ];
  }
  const result = await AdmissionInquiry.findAndCountAll({
    where,
    order: [['nextFollowUpAt', 'ASC'], ['createdAt', 'DESC']],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function getLead(id: number) {
  const lead = await AdmissionInquiry.findByPk(id);
  if (!lead) throw new AdmissionLeadError(404, 'Lead not found');
  const activities = await AdmissionLeadActivity.findAll({ where: { leadId: id }, order: [['occurredAt', 'ASC'], ['id', 'ASC']] });
  return { lead, activities };
}

export async function updateLead(id: number, input: Record<string, unknown>, actorId: number | null, transaction: Transaction) {
  const lead = await AdmissionInquiry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!lead) throw new AdmissionLeadError(404, 'Lead not found');
  if (input.leadStatus === 'LOST' && !lead.lostReason && !input.lostReason) {
    throw new AdmissionLeadError(422, 'A lost reason is required.', [{ field: 'lostReason', message: 'Provide a reason when losing a lead.' }]);
  }
  await lead.update(input, { transaction });
  await audit(actorId, 'ADMISSION_LEAD_UPDATED', 'AdmissionInquiry', id, { changedFields: Object.keys(input) }, transaction);
  return lead;
}

export async function addLeadActivity(id: number, input: {
  type: 'CALL' | 'MESSAGE' | 'NOTE';
  note: string;
  actorId: number | null;
}, transaction: Transaction) {
  const lead = await AdmissionInquiry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!lead) throw new AdmissionLeadError(404, 'Lead not found');
  const now = new Date();
  await AdmissionLeadActivity.create({
    leadId: id,
    activityType: input.type,
    note: input.note,
    previousStatus: lead.leadStatus ?? lead.status,
    newStatus: lead.leadStatus ?? lead.status,
    actorId: input.actorId,
    occurredAt: now,
  }, { transaction });
  if (!lead.firstResponseAt) await lead.update({ firstResponseAt: now }, { transaction });
  await audit(input.actorId, 'ADMISSION_LEAD_ACTIVITY_ADDED', 'AdmissionInquiry', id, { type: input.type }, transaction);
  return lead;
}

export async function changeLeadStatus(id: number, status: LeadStatus, lostReason: string | null, nextFollowUpAt: Date | null, actorId: number | null, transaction: Transaction) {
  if (status === 'LOST' && !lostReason) throw new AdmissionLeadError(422, 'A lost reason is required.', [{ field: 'lostReason', message: 'Provide a reason when losing a lead.' }]);
  const lead = await AdmissionInquiry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!lead) throw new AdmissionLeadError(404, 'Lead not found');
  const previous = lead.leadStatus ?? lead.status;
  await lead.update({
    leadStatus: status,
    status: status === 'INTERESTED' ? 'FOLLOW_UP'
      : status === 'CONVERTED' ? 'CONVERTED'
      : status === 'APPLIED' ? 'FOLLOW_UP'
      : status,
    lostReason: status === 'LOST' ? lostReason : null,
    nextFollowUpAt,
    handledBy: actorId,
  }, { transaction });
  await AdmissionLeadActivity.create({
    leadId: id,
    activityType: 'STATUS_CHANGE',
    note: status === 'LOST' ? lostReason : `Lead moved to ${status}.`,
    previousStatus: previous,
    newStatus: status,
    actorId,
    occurredAt: new Date(),
  }, { transaction });
  await audit(actorId, 'ADMISSION_LEAD_STATUS_CHANGED', 'AdmissionInquiry', id, { previousStatus: previous, newStatus: status, lostReason }, transaction);
  return lead;
}

export async function assignLeads(ids: number[], assignedTo: number | null, actorId: number | null, transaction: Transaction) {
  const results: Array<Record<string, unknown>> = [];
  for (const id of ids) {
    const lead = await AdmissionInquiry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!lead) {
      results.push({ id, success: false, status: 404, message: 'Lead not found.' });
      continue;
    }
    await lead.update({ assignedTo, handledBy: assignedTo ?? actorId }, { transaction });
    await AdmissionLeadActivity.create({
      leadId: id,
      activityType: 'NOTE',
      note: assignedTo ? `Lead assigned to user ${assignedTo}.` : 'Lead assignment cleared.',
      actorId,
      occurredAt: new Date(),
    }, { transaction });
    await audit(actorId, 'ADMISSION_LEAD_ASSIGNED', 'AdmissionInquiry', id, { assignedTo }, transaction);
    results.push({ id, success: true, assignedTo });
  }
  return { processed: results.filter((item) => item.success).length, failed: results.filter((item) => !item.success).length, results };
}

export async function convertLead(id: number, actorId: number | null, transaction: Transaction) {
  const lead = await AdmissionInquiry.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!lead) throw new AdmissionLeadError(404, 'Lead not found');
  if (lead.leadStatus === 'CONVERTED') throw new AdmissionLeadError(409, 'Lead has already been converted.');

  let applicant = await AdmissionApplicant.findOne({
    where: lead.email ? { [Op.or]: [{ email: lead.email }, ...(lead.phone ? [{ phone: lead.phone }] : [])] } : {},
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!applicant) {
    applicant = await AdmissionApplicant.create({
      admissionAccountId: null,
      name: lead.fullName,
      email: lead.email,
      phone: lead.phone ?? null,
      nationalIdNumber: null,
      dateOfBirth: null,
      gender: null,
      nationality: lead.nationality ?? null,
      address: null,
      guardianName: null,
      guardianPhone: null,
      guardianDetails: null,
      isMerged: false,
      mergedIntoApplicantId: null,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
  }

  await lead.update({
    leadStatus: 'CONVERTED',
    status: 'CONVERTED',
    applicantId: applicant.id,
  }, { transaction });
  await AdmissionLeadActivity.create({
    leadId: id,
    activityType: 'STATUS_CHANGE',
    note: `Lead converted to applicant ${applicant.id}.`,
    previousStatus: lead.leadStatus ?? lead.status,
    newStatus: 'CONVERTED',
    actorId,
    occurredAt: new Date(),
  }, { transaction });
  await queueAdmissionEmail({
    eventKey: `lead-converted:${lead.id}`,
    recipient: lead.email,
    subject: 'Complete your university application',
    body: `Thank you for your interest. Use this university application link to continue: ${process.env.FRONTEND_URL ?? 'http://localhost:5173'}/admission/apply?lead=${lead.id}`,
    transaction,
  });
  await audit(actorId, 'ADMISSION_LEAD_CONVERTED', 'AdmissionInquiry', id, { applicantId: applicant.id }, transaction);
  return { lead, applicantId: applicant.id };
}

export async function leadSummary(cycleId?: number) {
  const replacements: Record<string, unknown> = {};
  let cycleFilter = '';
  if (cycleId) {
    cycleFilter = ' WHERE admission_session_id = :cycleId';
    replacements.cycleId = cycleId;
  }
  const [statuses, sources, overdue] = await Promise.all([
    sequelize.query<{ status: string; count: number }>(`SELECT COALESCE(lead_status, UPPER(status)) AS status, COUNT(*) AS count FROM admission_inquiries${cycleFilter} GROUP BY COALESCE(lead_status, UPPER(status))`, { replacements, type: QueryTypes.SELECT }),
    sequelize.query<{ source: string; count: number }>(`SELECT COALESCE(lead_source, 'WEBSITE') AS source, COUNT(*) AS count FROM admission_inquiries${cycleFilter} GROUP BY COALESCE(lead_source, 'WEBSITE')`, { replacements, type: QueryTypes.SELECT }),
    sequelize.query<{ count: number }>(`SELECT COUNT(*) AS count FROM admission_inquiries${cycleFilter}${cycleFilter ? ' AND' : ' WHERE'} next_follow_up_at IS NOT NULL AND next_follow_up_at < NOW() AND lead_status <> 'LOST'`, { replacements, type: QueryTypes.SELECT }),
  ]);
  return { statuses, sources, overdueCount: Number(overdue[0]?.count ?? 0) };
}

export async function exportLeads(input: Parameters<typeof listLeads>[0], limit = 5000): Promise<string> {
  const result = await listLeads({ ...input, page: 1, pageSize: Math.min(Math.max(limit, 1), 5000) });
  const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const headers = ['Reference', 'Name', 'Email', 'Phone', 'Cycle ID', 'Program ID', 'Source', 'Status', 'Assigned To', 'Next Follow-up'];
  const rows = (result.data as Array<Record<string, unknown>>).map((lead) => [
    lead.reference, lead.fullName, lead.email, lead.phone, lead.admissionSessionId, lead.programInterestId,
    lead.leadSource, lead.leadStatus ?? lead.status, lead.assignedTo ?? lead.handledBy, lead.nextFollowUpAt,
  ]);
  return [headers.join(','), ...rows.map((row) => row.map(escape).join(','))].join('\n');
}
