import type { Transaction } from 'sequelize';
import { Op } from 'sequelize';
import { AdmissionCondition, AdmissionLetter, FeeAssessment, FeeAssessmentLine, FeeChallan, InternationalApplicantDetails, ScholarshipAward, ScholarshipScheme, type Row } from '../../student-records/models/admissionManagement.js';
import { loadContext, todayIso } from './admissionContext.js';

/**
 * Admission letters are stored as an immutable snapshot (HTML + data) with a unique number, so a later reprint always matches
 * what the applicant was given. Supported: offer, conditional offer, admission confirmation, visa support, scholarship award,
 * fee assessment, waitlist, rejection and withdrawal acknowledgement.
 */
type LetterType = 'OFFER' | 'CONDITIONAL_OFFER' | 'ADMISSION_CONFIRMATION' | 'VISA_SUPPORT' | 'SCHOLARSHIP_AWARD' | 'FEE_ASSESSMENT' | 'WAITLIST' | 'REJECTION' | 'WITHDRAWAL_ACKNOWLEDGEMENT';
const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string);
const fullName = (profile: Record<string, unknown>): string => [profile.firstName, profile.middleName, profile.lastName].filter(Boolean).join(' ') || 'Applicant';
const money = (amount: number | string, currency: string): string => `${currency} ${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const TYPE_CODE: Record<LetterType, string> = { OFFER: 'OFR', CONDITIONAL_OFFER: 'COF', ADMISSION_CONFIRMATION: 'ACF', VISA_SUPPORT: 'VSA', SCHOLARSHIP_AWARD: 'SCH', FEE_ASSESSMENT: 'FEE', WAITLIST: 'WTL', REJECTION: 'REJ', WITHDRAWAL_ACKNOWLEDGEMENT: 'WDR' };

export async function issueLetter(input: { applicationId: number; type: LetterType; actorId: number | null; extra?: Record<string, unknown>; transaction: Transaction }): Promise<Row> {
  const { transaction } = input;
  const context = await loadContext(input.applicationId, transaction);
  if (!context) throw new Error('Application not found');
  const name = fullName(context.profile); const program = `${context.degree?.abbreviation ? `${context.degree.abbreviation} ` : ''}${context.program.name}`;
  const rows: string[] = []; const data: Record<string, unknown> = { applicant: name, applicationNumber: context.application.applicationNumber, program: context.program.name, programCode: context.program.code, session: context.session.name, ...(input.extra ?? {}) };
  let subject = ''; let intro = '';
  const pendingConditions = (await AdmissionCondition.findAll({ where: { applicationId: input.applicationId, status: { [Op.in]: ['PENDING', 'SUBMITTED'] } }, transaction })).map((row) => ({ title: row.title, requiredBefore: row.requiredBefore, deadline: row.deadline }));
  const pushConditions = (): void => { if (pendingConditions.length) { rows.push('<p>This admission is subject to the following conditions:</p><ul>' + pendingConditions.map((item) => `<li>${escapeHtml(item.title)}${item.deadline ? ` (by ${escapeHtml(item.deadline)})` : ''} - before ${escapeHtml(String(item.requiredBefore).toLowerCase().replaceAll('_', ' '))}</li>`).join('') + '</ul>'); data.conditions = pendingConditions; } };
  switch (input.type) {
    case 'OFFER': case 'CONDITIONAL_OFFER': {
      subject = `${pendingConditions.length ? 'Conditional offer' : 'Offer'} of admission - ${program}`; intro = `We are pleased to offer you admission to <strong>${escapeHtml(program)}</strong> (${escapeHtml(context.session.name)}).`;
      if (input.extra?.expiresAt) rows.push(`<p>Please respond to this offer by <strong>${escapeHtml(new Date(String(input.extra.expiresAt)).toISOString().slice(0, 10))}</strong>; the seat is released automatically afterwards.</p>`);
      pushConditions(); break;
    }
    case 'ADMISSION_CONFIRMATION': case 'VISA_SUPPORT': {
      subject = input.type === 'VISA_SUPPORT' ? `Letter in support of a student visa - ${program}` : `Confirmation of admission - ${program}`;
      intro = `This is to confirm that <strong>${escapeHtml(name)}</strong> has been admitted to <strong>${escapeHtml(program)}</strong> (${escapeHtml(context.session.name)})${input.extra?.studentNumber ? ` and has been assigned student number <strong>${escapeHtml(input.extra.studentNumber)}</strong>` : ''}.`;
      if (context.classesStartDate) rows.push(`<p>Classes begin on ${escapeHtml(context.classesStartDate)}.</p>`);
      const details = await InternationalApplicantDetails.findOne({ where: { applicationId: input.applicationId }, transaction });
      if (input.type === 'VISA_SUPPORT') { rows.push(`<p>Nationality: ${escapeHtml(details?.nationalityCountry ?? '')}; passport number: ${escapeHtml(details?.passportNumber ?? '')}.</p><p>The university supports the issue of a student visa for the full duration of the programme.</p>`); data.passportNumber = details?.passportNumber ?? null; }
      pushConditions(); break;
    }
    case 'SCHOLARSHIP_AWARD': {
      const award = input.extra?.awardId ? await ScholarshipAward.findByPk(Number(input.extra.awardId), { transaction }) : null;
      const scheme = award ? await ScholarshipScheme.findByPk(award.schemeId, { transaction }) : null;
      subject = `Scholarship award - ${scheme?.name ?? ''}`; intro = `You have been awarded the <strong>${escapeHtml(scheme?.name ?? 'scholarship')}</strong>.`;
      if (award) { rows.push(`<p>Benefit: ${award.benefitType === 'FULL' ? 'full tuition' : award.benefitType === 'PERCENT' ? `${award.benefitPercent}% of eligible fees` : money(award.benefitAmount ?? 0, award.currency)}. Duration: ${award.durationSemesters ? `${award.durationSemesters} semesters` : 'as per scheme rules'}.</p>`); const continuation = award.continuation as Record<string, unknown> | null; if (continuation && Object.keys(continuation).length) rows.push(`<p>Continuation criteria: ${escapeHtml(Object.entries(continuation).map(([key, value]) => `${key} ${value}`).join(', '))}.</p>`); data.awardLetterNumber = award.awardLetterNumber; }
      break;
    }
    case 'FEE_ASSESSMENT': {
      const assessment = await FeeAssessment.findOne({ where: { applicationId: input.applicationId, status: 'ISSUED' }, order: [['version', 'DESC']], transaction });
      subject = `Fee assessment - ${program}`; intro = 'Your fee assessment for the first semester is below.';
      if (assessment) {
        const lines = await FeeAssessmentLine.findAll({ where: { assessmentId: assessment.id }, order: [['id', 'ASC']], transaction }); const challans = await FeeChallan.findAll({ where: { assessmentId: assessment.id, status: { [Op.ne]: 'CANCELLED' } }, order: [['installmentNumber', 'ASC']], transaction });
        rows.push('<table border="1" cellpadding="4" cellspacing="0"><tr><th>Item</th><th>Gross</th><th>Adjustment</th><th>Net</th></tr>' + lines.map((line) => `<tr><td>${escapeHtml(line.description)}</td><td>${money(line.grossAmount, assessment.currency)}</td><td>${money(line.adjustmentAmount, assessment.currency)}</td><td>${money(line.netAmount, assessment.currency)}</td></tr>`).join('') + `<tr><td><strong>Total</strong></td><td>${money(assessment.grossAmount, assessment.currency)}</td><td>${money(assessment.adjustmentTotal, assessment.currency)}</td><td><strong>${money(assessment.netAmount, assessment.currency)}</strong></td></tr></table>`);
        rows.push('<p>Payment schedule:</p><ul>' + challans.map((challan) => `<li>${escapeHtml(challan.challanNumber)}: ${money(challan.amountDue, challan.currency)} due ${escapeHtml(challan.dueDate)}</li>`).join('') + '</ul>');
        data.assessmentId = assessment.id; data.net = Number(assessment.netAmount); data.currency = assessment.currency;
      }
      break;
    }
    case 'WAITLIST': subject = `Waitlist status - ${program}`; intro = `Your application for <strong>${escapeHtml(program)}</strong> has been placed on the waitlist${input.extra?.rank ? ` (position ${escapeHtml(input.extra.rank)})` : ''}. You will be contacted if a seat becomes available.`; break;
    case 'REJECTION': subject = `Admission decision - ${program}`; intro = `We regret that we are unable to offer you admission to <strong>${escapeHtml(program)}</strong> in this cycle.`; if (input.extra?.reason) rows.push(`<p>${escapeHtml(input.extra.reason)}</p>`); break;
    case 'WITHDRAWAL_ACKNOWLEDGEMENT': subject = `Acknowledgement of withdrawal - ${program}`; intro = `We acknowledge the withdrawal of <strong>${escapeHtml(name)}</strong> from <strong>${escapeHtml(program)}</strong>.`; if (input.extra?.refundNumber) rows.push(`<p>Refund reference: ${escapeHtml(input.extra.refundNumber)}.</p>`); break;
  }
  const letterNumber = `${TYPE_CODE[input.type]}-${new Date().getUTCFullYear()}-${String(input.applicationId).padStart(6, '0')}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const bodyHtml = `<div class="letter"><p>${escapeHtml(todayIso())} &middot; Ref ${escapeHtml(letterNumber)}</p><p>Dear ${escapeHtml(name)},</p><p>${intro}</p>${rows.join('')}<p>Admissions Office</p></div>`;
  return AdmissionLetter.create({ applicationId: input.applicationId, letterType: input.type, letterNumber, subject, bodyHtml, data, status: 'ISSUED', issuedBy: input.actorId, issuedAt: new Date() }, { transaction });
}
