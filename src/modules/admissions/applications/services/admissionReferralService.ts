import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { AdmissionReferralPartner } from '../../student-records/models/admissionCommunications.js';
import { referralCode } from './admissionCommunicationsPolicy.js';
import { AdmissionCommunicationsError } from './admissionCommunicationErrors.js';

export async function createReferralPartner(input: {
  code: string;
  name: string;
  type: 'SCHOOL' | 'AGENT' | 'CAMPAIGN' | 'ALUMNI' | 'OTHER';
  contactEmail?: string | null;
  actorId: number;
}) {
  const code = referralCode(input.code);
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code)) throw new AdmissionCommunicationsError(422, 'Referral code must use 2-40 letters, numbers, underscores, or hyphens.');
  try {
    const partner = await AdmissionReferralPartner.create({
      code,
      name: input.name.trim(),
      type: input.type,
      contactEmail: input.contactEmail?.trim().toLowerCase() || null,
      isActive: true,
      createdBy: input.actorId,
      updatedBy: input.actorId,
    });
    await audit(input.actorId, 'ADMISSION_REFERRAL_PARTNER_CREATED', 'AdmissionReferralPartner', partner.id, { code, type: input.type });
    return partner;
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'SequelizeUniqueConstraintError') {
      throw new AdmissionCommunicationsError(409, 'Referral code already exists.');
    }
    throw error;
  }
}

export async function resolveReferralPartnerId(code: string | null | undefined, transaction?: import('sequelize').Transaction): Promise<number | null> {
  if (!code?.trim()) return null;
  const partner = await AdmissionReferralPartner.findOne({
    where: { code: referralCode(code), isActive: true },
    attributes: ['id'],
    transaction,
  });
  if (!partner) throw new AdmissionCommunicationsError(422, 'Referral code is invalid or inactive.');
  return Number(partner.id);
}

export async function referralPartnerReport(input: { partnerId?: number; cycleId?: number }) {
  const replacements: Record<string, number> = {};
  const filters: string[] = [];
  if (input.partnerId) { filters.push('partner.id = :partnerId'); replacements.partnerId = input.partnerId; }
  const leadCycle = input.cycleId ? ' AND lead.admission_session_id = :cycleId' : '';
  const applicationCycle = input.cycleId ? ' AND application.admission_session_id = :cycleId' : '';
  if (input.cycleId) replacements.cycleId = input.cycleId;
  const partnerFilter = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  return sequelize.query<Record<string, unknown>>(
    `SELECT partner.id AS partnerId, partner.code, partner.name, partner.type,
            (SELECT COUNT(*) FROM admission_inquiries lead
              WHERE lead.referral_partner_id=partner.id${leadCycle}) AS leads,
            (SELECT COUNT(*) FROM admission_applications application
              WHERE application.referral_partner_id=partner.id${applicationCycle}) AS applications,
            (SELECT COUNT(*) FROM admission_applications application
              WHERE application.referral_partner_id=partner.id
                AND application.application_status='ENROLLED'${applicationCycle}) AS enrolled
       FROM admission_referral_partners partner ${partnerFilter}
      ORDER BY partner.name,partner.id`,
    { replacements, type: QueryTypes.SELECT },
  );
}
