import { Op, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { StudentProfile, User } from '../../../../models/index.js';
import { AdmissionEnrollment } from '../../applications/models/admissionWorkflow.js';
import { ProgrammeCohort, ProgrammeCohortSection } from '../../../academic/index.js';
import { StudentAdmissionRecord, type Row } from '../models/admissionManagement.js';
import { StudentCohortHistory } from '../../../../models/studentSIS.js';
import { audit } from '../../../../services/admission/auditLog.js';

export type AllocationRule = 'FILL_IN_ORDER' | 'BALANCE' | 'GENDER' | 'MERIT' | 'ALPHABETICAL';
export class AllocationError extends Error { constructor(public status: number, message: string) { super(message); } }
const active = { status: { [Op.ne]: 'WITHDRAWN' } };

async function sectionsFor(cohortId: number, transaction?: Transaction, lock = false) {
  return ProgrammeCohortSection.findAll({ where: { cohortId }, order: [['sectionCode', 'ASC']], transaction, ...(lock ? { lock: transaction?.LOCK.UPDATE } : {}) });
}
async function counts(sections: ProgrammeCohortSection[], transaction?: Transaction) {
  const result = new Map<number, number>();
  for (const section of sections) result.set(section.id, await StudentAdmissionRecord.count({ where: { sectionId: section.id, ...active }, transaction }));
  return result;
}
async function studentsFor(cohortId: number, transaction?: Transaction) {
  return StudentAdmissionRecord.findAll({ where: { cohortId, sectionId: null, ...active }, order: [['id', 'ASC']], transaction });
}
function choose(sectionRows: ProgrammeCohortSection[], countsById: Map<number, number>, record: Row, rule: AllocationRule, gender?: string | null) {
  const eligible = sectionRows.filter((section) => section.status === 'OPEN' && Number(countsById.get(section.id) ?? 0) < Number(section.capacity) && (!section.genderRestriction || section.genderRestriction === gender) && (!section.programRestrictionId || Number(section.programRestrictionId) === Number(record.get('programId'))));
  if (!eligible.length) return null;
  if (rule === 'BALANCE') return eligible.slice().sort((a, b) => (Number(countsById.get(a.id)) - Number(countsById.get(b.id))) || a.sectionCode.localeCompare(b.sectionCode))[0];
  return eligible[0];
}
async function orderedStudents(rows: Row[], rule: AllocationRule, transaction?: Transaction) {
  if (rule === 'MERIT') { const enrollments = await AdmissionEnrollment.findAll({ where: { id: rows.map((row) => Number(row.get('enrollmentId'))) }, attributes: ['id', 'meritListEntryId'], transaction }); const ranks = new Map(enrollments.map((row) => [row.id, Number(row.get('meritListEntryId') ?? Number.MAX_SAFE_INTEGER)])); return rows.slice().sort((a, b) => (ranks.get(Number(a.get('enrollmentId'))) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(Number(b.get('enrollmentId'))) ?? Number.MAX_SAFE_INTEGER) || Number(a.id) - Number(b.id)); }
  if (rule !== 'ALPHABETICAL') return rows;
  const users = await User.findAll({ where: { id: rows.map((row) => Number(row.get('studentUserId'))) }, attributes: ['id', 'name'], transaction });
  const names = new Map(users.map((user) => [user.id, String(user.name ?? '')]));
  return rows.slice().sort((a, b) => (names.get(Number(a.get('studentUserId'))) ?? '').localeCompare(names.get(Number(b.get('studentUserId'))) ?? '') || Number(a.id) - Number(b.id));
}
async function genders(rows: Row[], transaction?: Transaction) { const profiles = await StudentProfile.findAll({ where: { userId: rows.map((row) => Number(row.get('studentUserId'))) }, attributes: ['userId', 'gender'], transaction }); return new Map(profiles.map((profile) => [profile.userId, String(profile.gender ?? '').trim().toUpperCase() || null])); }
export async function previewAllocation(cohortId: number, rule: AllocationRule, transaction?: Transaction) {
  const cohort = await ProgrammeCohort.findByPk(cohortId, { transaction }); if (!cohort) throw new AllocationError(404, 'Batch not found');
  const sections = await sectionsFor(cohortId, transaction); const countMap = await counts(sections, transaction); const rows = await orderedStudents(await studentsFor(cohortId, transaction), rule, transaction); const genderMap = await genders(rows, transaction); const proposed: Array<Record<string, unknown>> = [];
  for (const row of rows) { const section = choose(sections, countMap, row, rule, genderMap.get(Number(row.get('studentUserId'))) ?? null); if (section) { proposed.push({ studentUserId: Number(row.get('studentUserId')), currentSectionId: row.get('sectionId'), sectionId: section.id, sectionCode: section.sectionCode }); countMap.set(section.id, Number(countMap.get(section.id)) + 1); } }
  return { cohort: cohort.toJSON(), rule, sections: sections.map((section) => ({ ...section.toJSON(), allocated: countMap.get(section.id) ?? 0, available: Math.max(0, Number(section.capacity) - Number(countMap.get(section.id) ?? 0)) })), unallocated: rows.filter((row) => !proposed.some((item) => item.studentUserId === Number(row.get('studentUserId')))).map((row) => Number(row.get('studentUserId'))), proposed };
}
export async function assignRecordToSection(record: Row, cohort: ProgrammeCohort, section: ProgrammeCohortSection, reason: string, actorId: number | null, transaction: Transaction) {
  const previousCohortId = record.get('cohortId') == null ? null : Number(record.get('cohortId')); const previousSectionId = record.get('sectionId') == null ? null : Number(record.get('sectionId'));
  await record.update({ cohortId: cohort.id, sectionId: section.id }, { transaction });
  if (record.get('enrollmentId')) await AdmissionEnrollment.update({ cohortId: cohort.id, sectionId: section.id }, { where: { id: Number(record.get('enrollmentId')) }, transaction });
  const history = await StudentCohortHistory.create({ studentUserId: Number(record.get('studentUserId')), previousCohortId, newCohortId: cohort.id, previousSectionId, newSectionId: section.id, reason, changedBy: actorId, changedAt: new Date() }, { transaction });
  await audit(actorId, 'SIS_STUDENT_SECTION_ASSIGNED', 'StudentAdmissionRecord', Number(record.id), { old: { cohortId: previousCohortId, sectionId: previousSectionId }, new: { cohortId: cohort.id, sectionId: section.id }, reason }, transaction);
  return history;
}
export async function commitAllocation(cohortId: number, rule: AllocationRule, actorId: number | null) {
  return sequelize.transaction(async (transaction) => { const cohort = await ProgrammeCohort.findByPk(cohortId, { transaction, lock: transaction.LOCK.UPDATE }); if (!cohort) throw new AllocationError(404, 'Batch not found'); const sections = await sectionsFor(cohortId, transaction, true); const countMap = await counts(sections, transaction); const rows = await orderedStudents(await studentsFor(cohortId, transaction), rule, transaction); const genderMap = await genders(rows, transaction); const assignments = [];
    for (const row of rows) { const section = choose(sections, countMap, row, rule, genderMap.get(Number(row.get('studentUserId'))) ?? null); if (!section) throw new AllocationError(409, `No capacity is available for student ${row.get('studentUserId')}`); await assignRecordToSection(row, cohort, section, `Allocation committed using ${rule}`, actorId, transaction); countMap.set(section.id, Number(countMap.get(section.id)) + 1); assignments.push({ studentUserId: Number(row.get('studentUserId')), sectionId: section.id, sectionCode: section.sectionCode }); }
    await audit(actorId, 'SIS_ALLOCATION_COMMITTED', 'ProgrammeCohort', cohortId, { rule, count: assignments.length }, transaction); return { cohortId, rule, assignments };
  });
}
export async function moveRecordToSection(studentUserId: number, sectionId: number, reason: string, actorId: number | null, transaction: Transaction) {
  const record = await StudentAdmissionRecord.findOne({ where: { studentUserId }, transaction, lock: transaction.LOCK.UPDATE }); const section = await ProgrammeCohortSection.findByPk(sectionId, { transaction, lock: transaction.LOCK.UPDATE }); if (!record || !section) throw new AllocationError(404, 'Student or target section not found'); if (section.status !== 'OPEN') throw new AllocationError(409, 'Target section is not open'); const occupied = await StudentAdmissionRecord.count({ where: { sectionId, ...active, studentUserId: { [Op.ne]: studentUserId } }, transaction }); if (occupied >= Number(section.capacity)) throw new AllocationError(409, 'Target section is at capacity'); const cohort = await ProgrammeCohort.findByPk(section.cohortId, { transaction, lock: transaction.LOCK.UPDATE }); if (!cohort || Number(record.get('programId')) !== Number(cohort.get('programId'))) throw new AllocationError(409, 'Student and target batch do not match'); await assignRecordToSection(record, cohort, section, reason, actorId, transaction); return { studentUserId, sectionId };
}
export async function moveStudent(studentUserId: number, sectionId: number, reason: string, actorId: number | null) { return sequelize.transaction((transaction) => moveRecordToSection(studentUserId, sectionId, reason, actorId, transaction)); }
export async function bulkMove(items: Array<{ studentUserId: number; sectionId: number }>, reason: string, actorId: number | null) { return sequelize.transaction(async (transaction) => { const result = []; for (const item of items) result.push(await moveRecordToSection(item.studentUserId, item.sectionId, reason, actorId, transaction)); return result; }); }
export async function capacitySummary(cohortId: number) { const sections = await sectionsFor(cohortId); const countMap = await counts(sections); return sections.map((section) => ({ ...section.toJSON(), allocated: countMap.get(section.id) ?? 0, available: Math.max(0, Number(section.capacity) - Number(countMap.get(section.id) ?? 0)) })); }
