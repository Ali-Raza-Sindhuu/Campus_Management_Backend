import { Op, type Transaction } from 'sequelize';
import { AdmissionApplication, Program, ProgramAdmissionSession } from '../../../../models/index.js';
import { AdmissionEnrollment } from '../../applications/models/admissionWorkflow.js';
import { ProgrammeCohort, ProgrammeCohortSection } from '../../../academic/index.js';
import { StudentAdmissionRecord, type Row } from '../models/admissionManagement.js';
import { config } from '../../../../config/env.js';
import { StudentCohortHistory } from '../../../../models/studentSIS.js';

const sectionCode = (index: number): string => String.fromCharCode(65 + index);

export async function assignAcademicGrouping(input: { record: Row; enrollmentId: number; actorId: number | null; transaction: Transaction }): Promise<{ cohort: ProgrammeCohort; section: ProgrammeCohortSection }> {
  const application = await AdmissionApplication.findByPk(Number(input.record.get('applicationId')), { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!application) throw new Error('Admission application is required for academic handover');
  const offering = await ProgramAdmissionSession.findByPk(application.programAdmissionSessionId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!offering) throw new Error('Programme admission offering is required for academic handover');
  const programId = Number(input.record.get('programId'));
  const program = await Program.findByPk(programId, { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  if (!program) throw new Error('Programme is required for academic handover');
  const curriculumVersionId = Number(input.record.get('curriculumVersionId') ?? 0);
  const entrySemesterId = Number(input.record.get('entrySemesterId') ?? 0);
  const code = `COHORT-${programId}-${application.admissionSessionId}-${entrySemesterId}-${curriculumVersionId}`;
  let cohort = await ProgrammeCohort.findOne({ where: { code }, transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  const approvedIntake = program.approvedIntakeCapacity == null ? Number(offering.availableSeats) : Math.min(Number(program.approvedIntakeCapacity), Number(offering.availableSeats));
  if (!cohort) cohort = await ProgrammeCohort.create({ programId, curriculumVersionId: curriculumVersionId || null, code, name: code, admissionSessionId: application.admissionSessionId, entrySemesterId: entrySemesterId || null, entrySemesterNumber: Number(input.record.get('entrySemesterNumber') ?? 1), intakeCapacity: approvedIntake, status: 'ACTIVE', createdBy: input.actorId, updatedBy: input.actorId }, { transaction: input.transaction });
  if (input.record.get('cohortId') && input.record.get('sectionId')) {
    const existing = await ProgrammeCohortSection.findByPk(Number(input.record.get('sectionId')), { transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
    if (existing) return { cohort, section: existing };
  }
  const assignedToCohort = await StudentAdmissionRecord.count({ where: { cohortId: cohort.id, status: { [Op.ne]: 'WITHDRAWN' } }, transaction: input.transaction });
  const intakeCapacity = cohort.intakeCapacity == null ? approvedIntake : Number(cohort.intakeCapacity);
  if (assignedToCohort >= intakeCapacity) throw new Error('Approved programme intake capacity has been reached');
  const capacity = Math.max(1, Math.min(Number(program.defaultSectionCapacity ?? config.admission.defaultSectionCapacity), intakeCapacity));
  const sections = await ProgrammeCohortSection.findAll({ where: { cohortId: cohort.id, status: 'OPEN' }, order: [['sectionCode', 'ASC']], transaction: input.transaction, lock: input.transaction.LOCK.UPDATE });
  let section: ProgrammeCohortSection | undefined;
  for (const candidate of sections) {
    const assigned = await StudentAdmissionRecord.count({ where: { sectionId: candidate.id, status: { [Op.ne]: 'WITHDRAWN' } }, transaction: input.transaction });
    if (assigned < Number(candidate.capacity)) { section = candidate; break; }
  }
  if (!section) {
    const index = await ProgrammeCohortSection.count({ where: { cohortId: cohort.id }, transaction: input.transaction });
    const code = sectionCode(index);
    section = await ProgrammeCohortSection.create({ cohortId: cohort.id, sectionCode: code, sectionName: `Section ${code}`, capacity: Math.min(capacity, intakeCapacity - assignedToCohort), status: 'OPEN' }, { transaction: input.transaction });
  }
  const previousCohortId = input.record.get('cohortId') == null ? null : Number(input.record.get('cohortId'));
  const previousSectionId = input.record.get('sectionId') == null ? null : Number(input.record.get('sectionId'));
  await input.record.update({ cohortId: cohort.id, sectionId: section.id }, { transaction: input.transaction });
  await StudentCohortHistory.create({
    studentUserId: Number(input.record.get('studentUserId')),
    previousCohortId,
    newCohortId: cohort.id,
    previousSectionId,
    newSectionId: section.id,
    reason: previousCohortId === null ? 'Assigned on enrollment approval' : 'Academic grouping assignment updated',
    changedBy: input.actorId,
    changedAt: new Date(),
  }, { transaction: input.transaction });
  await AdmissionEnrollment.update({ cohortId: cohort.id, sectionId: section.id }, { where: { id: input.enrollmentId }, transaction: input.transaction });
  return { cohort, section };
}
