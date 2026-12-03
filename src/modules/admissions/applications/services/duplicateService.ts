import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionDuplicateFlag, InternationalApplicantDetails } from '../../student-records/models/admissionManagement.js';
import { loadContext, normalizeCnic, normalizePassport } from './admissionContext.js';

/**
 * Duplicate-applicant detection. A person can legitimately apply to several programmes, so the same CNIC across
 * different offerings is not blocked, but it is flagged for review; the same CNIC/passport as an enrolled student,
 * or twice for the same offering, must be cleared by staff before an offer can be issued.
 */
const mask = (value: string): string => (value.length <= 4 ? '****' : `${'*'.repeat(value.length - 4)}${value.slice(-4)}`);

export async function detectDuplicates(applicationId: number, transaction?: Transaction): Promise<number> {
  const context = await loadContext(applicationId, transaction);
  if (!context) return 0;
  const { application } = context;
  const matches: Array<{ type: 'CNIC' | 'B_FORM' | 'PASSPORT' | 'PHONE_DOB' | 'EMAIL'; value: string; applicationId: number | null; userId: number | null }> = [];
  const cnic = normalizeCnic(context.profile.cnic);
  if (cnic.length >= 5) {
    const others = await sequelize.query<{ id: number }>("SELECT id FROM admission_applications WHERE id <> :id AND application_status NOT IN ('DRAFT') AND REPLACE(REPLACE(JSON_UNQUOTE(JSON_EXTRACT(applicant_profile, '$.cnic')), '-', ''), ' ', '') = :cnic", { replacements: { id: application.id, cnic }, type: QueryTypes.SELECT, transaction });
    for (const row of others) matches.push({ type: 'CNIC', value: cnic, applicationId: row.id, userId: null });
    const students = await sequelize.query<{ user_id: number }>("SELECT user_id FROM student_profiles WHERE REPLACE(REPLACE(cnic, '-', ''), ' ', '') = :cnic", { replacements: { cnic }, type: QueryTypes.SELECT, transaction });
    for (const row of students) matches.push({ type: 'CNIC', value: cnic, applicationId: null, userId: row.user_id });
  }
  const international = await InternationalApplicantDetails.findOne({ where: { applicationId: application.id }, transaction });
  const passport = normalizePassport(international?.passportNumber);
  if (passport.length >= 5) {
    const others = await sequelize.query<{ application_id: number }>("SELECT application_id FROM international_applicant_details WHERE application_id <> :id AND UPPER(REPLACE(passport_number, ' ', '')) = :passport", { replacements: { id: application.id, passport }, type: QueryTypes.SELECT, transaction });
    for (const row of others) matches.push({ type: 'PASSPORT', value: passport, applicationId: row.application_id, userId: null });
  }
  const phone = String(context.profile.phone ?? '').replace(/\D/g, ''); const dob = context.dateOfBirth;
  if (phone.length >= 7 && dob) {
    const others = await sequelize.query<{ id: number }>("SELECT id FROM admission_applications WHERE id <> :id AND application_status NOT IN ('DRAFT') AND REPLACE(REPLACE(REPLACE(JSON_UNQUOTE(JSON_EXTRACT(applicant_profile, '$.phone')), '-', ''), ' ', ''), '+', '') = :phone AND JSON_UNQUOTE(JSON_EXTRACT(applicant_profile, '$.dateOfBirth')) = :dob", { replacements: { id: application.id, phone, dob }, type: QueryTypes.SELECT, transaction });
    for (const row of others) matches.push({ type: 'PHONE_DOB', value: phone, applicationId: row.id, userId: null });
  }
  let created = 0;
  for (const match of matches) {
    const [flag, isNew] = await AdmissionDuplicateFlag.findOrCreate({ where: { applicationId: application.id, matchedApplicationId: match.applicationId, matchedUserId: match.userId, matchType: match.type }, defaults: { applicationId: application.id, matchedApplicationId: match.applicationId, matchedUserId: match.userId, matchType: match.type, matchValueMasked: mask(match.value), status: 'OPEN' }, transaction });
    void flag; if (isNew) created += 1;
  }
  return created;
}

export async function openDuplicateCount(applicationId: number, transaction?: Transaction): Promise<number> {
  return AdmissionDuplicateFlag.count({ where: { applicationId, status: 'OPEN' }, transaction });
}
