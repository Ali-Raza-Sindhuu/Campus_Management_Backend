import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { AdmissionApplication, AdmissionSession, Program, ProgramAdmissionSession, Semester } from '../../../../models/index.js';
import { AdmissionQuotaType, AdmissionSeatAllocation, AdmissionWaitlistEntry, ProgramSeatQuota } from '../../student-records/models/admissionManagement.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { eligibilityReadinessForCycle } from './admissionEligibilityService.js';
import { meritFormulaReadinessForCycle } from './admissionMeritFormulaService.js';

export class AdmissionSetupError extends Error {
  constructor(message: string, public status: number, public errors: Array<Record<string, unknown>> = []) {
    super(message);
  }
}

export type CycleValues = {
  code: string;
  name: string;
  degreeLevelId?: number | null;
  intakeTermId: number;
  applicationOpenAt: string;
  applicationCloseAt: string;
  lateCloseAt?: string | null;
  testStart: string;
  testEnd: string;
  meritPublishDate: string;
  enrollmentDeadline: string;
  notes?: string | null;
};

const cycleStatuses = ['DRAFT', 'OPEN', 'CLOSED', 'MERIT', 'OFFERS', 'ENROLLMENT', 'COMPLETED', 'ARCHIVED'] as const;
const nextCycleStatus: Record<string, string> = {
  DRAFT: 'OPEN',
  UPCOMING: 'OPEN',
  OPEN: 'CLOSED',
  CLOSED: 'MERIT',
  MERIT: 'OFFERS',
  OFFERS: 'ENROLLMENT',
  ENROLLMENT: 'COMPLETED',
  COMPLETED: 'ARCHIVED',
};

export function serializeCycle(cycle: AdmissionSession): Record<string, unknown> {
  const row = cycle.get({ plain: true }) as Record<string, unknown>;
  const status = String(row.status ?? 'DRAFT').toLowerCase();
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    degreeLevelId: row.degreeLevelId,
    intakeTermId: row.intakeSemesterId,
    applicationOpenAt: row.applicationOpenAt,
    applicationCloseAt: row.applicationCloseAt,
    lateCloseAt: row.lateCloseAt,
    testStart: row.testStart,
    testEnd: row.testEnd,
    meritPublishDate: row.meritPublishDate,
    enrollmentDeadline: row.enrollmentDeadline,
    status: status === 'upcoming' ? 'draft' : status,
    notes: row.description,
    isActive: row.isActive,
  };
}

export function validateCycleDates(values: Pick<CycleValues, 'applicationOpenAt' | 'applicationCloseAt' | 'lateCloseAt' | 'testStart' | 'testEnd' | 'meritPublishDate' | 'enrollmentDeadline'>): void {
  const timeline = [
    ['applicationOpenAt', values.applicationOpenAt],
    ['applicationCloseAt', values.applicationCloseAt],
    ...(values.lateCloseAt ? [['lateCloseAt', values.lateCloseAt] as [string, string]] : []),
    ['testStart', values.testStart],
    ['testEnd', values.testEnd],
    ['meritPublishDate', values.meritPublishDate],
    ['enrollmentDeadline', values.enrollmentDeadline],
  ] as Array<[string, string]>;
  const errors: Array<Record<string, unknown>> = [];
  for (let index = 1; index < timeline.length; index += 1) {
    if (new Date(timeline[index][1]).getTime() < new Date(timeline[index - 1][1]).getTime()) {
      errors.push({ field: timeline[index][0], message: `${timeline[index][0]} must be on or after ${timeline[index - 1][0]}.` });
    }
  }
  if (errors.length) throw new AdmissionSetupError('Cycle dates are not in chronological order.', 422, errors);
}

async function intakeTerm(id: number, transaction?: Transaction): Promise<{ id: number; academicYearId: number; academicYear: string; season: string | null; type: string }> {
  const [term] = await sequelize.query<{ id: number; academicYearId: number; academicYear: string; season: string | null; type: string }>(
    `SELECT s.id, s.academic_year_id AS academicYearId, ay.code AS academicYear,
            s.season, s.type
     FROM semesters s JOIN academic_years ay ON ay.id = s.academic_year_id
     WHERE s.id = :id`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  if (!term) throw new AdmissionSetupError('Intake term not found.', 404, [{ field: 'intakeTermId', message: 'Select an existing academic term.' }]);
  return term;
}

function sessionType(term: { season: string | null; type: string }): 'SPRING' | 'FALL' | 'SUMMER' | 'OTHER' {
  const season = String(term.season ?? '').toUpperCase();
  if (season === 'SPRING' || season === 'FALL' || season === 'SUMMER') return season;
  return String(term.type).toLowerCase() === 'summer' ? 'SUMMER' : 'OTHER';
}

function cycleDates(values: CycleValues) {
  validateCycleDates(values);
  const appEnd = values.lateCloseAt ?? values.applicationCloseAt;
  return {
    applicationStartDate: values.applicationOpenAt.slice(0, 10),
    applicationEndDate: appEnd.slice(0, 10),
    applicationOpenAt: values.applicationOpenAt,
    applicationCloseAt: values.applicationCloseAt,
    lateCloseAt: values.lateCloseAt ?? null,
    testStart: values.testStart,
    testEnd: values.testEnd,
    meritPublishDate: values.meritPublishDate,
    enrollmentDeadline: values.enrollmentDeadline,
  };
}

export async function listCycles(input: { search?: string; status?: string; intakeTermId?: number; page: number; pageSize: number; sort?: 'id' | 'code' | 'name' | 'status' | 'createdAt'; direction?: 'asc' | 'desc' }) {
  const where: Record<string | symbol, unknown> = {};
  if (input.search) where[Op.or] = [{ name: { [Op.like]: `%${input.search}%` } }, { code: { [Op.like]: `%${input.search}%` } }];
  if (input.intakeTermId) where.intakeSemesterId = input.intakeTermId;
  if (input.status) {
    const status = input.status.toUpperCase();
    where.status = ['DRAFT', 'UPCOMING'].includes(status) ? { [Op.in]: ['DRAFT', 'UPCOMING'] } : status;
  }
  const result = await AdmissionSession.findAndCountAll({
    where,
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
    order: [[input.sort ?? 'id', (input.direction ?? 'desc').toUpperCase()], ['id', 'DESC']],
  });
  return { data: result.rows.map(serializeCycle), meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function getCycle(id: number, transaction?: Transaction, lock?: boolean): Promise<AdmissionSession> {
  const cycle = await AdmissionSession.findByPk(id, { transaction, ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {}) });
  if (!cycle) throw new AdmissionSetupError('Admission cycle not found.', 404);
  return cycle;
}

export async function createCycle(values: CycleValues, actorId: number | null, transaction: Transaction): Promise<AdmissionSession> {
  const term = await intakeTerm(values.intakeTermId, transaction);
  if (values.degreeLevelId) {
    const [degreeLevel] = await sequelize.query<{ id: number }>('SELECT id FROM degree_levels WHERE id = :id', {
      replacements: { id: values.degreeLevelId }, type: QueryTypes.SELECT, transaction,
    });
    if (!degreeLevel) throw new AdmissionSetupError('Degree level not found.', 422, [{ field: 'degreeLevelId', message: 'Select an existing degree level.' }]);
  }
  const dates = cycleDates(values);
  const cycle = await AdmissionSession.create({
    code: values.code,
    name: values.name,
    academicYear: term.academicYear,
    academicYearId: term.academicYearId,
    intakeSemesterId: term.id,
    degreeLevelId: values.degreeLevelId ?? null,
    sessionType: sessionType(term),
    ...dates,
    description: values.notes ?? null,
    status: 'DRAFT',
    isActive: false,
  }, { transaction });
  await sequelize.query(
    `UPDATE academic_program_offerings
     SET admission_session_id = :cycleId, seats = 0, updated_at = NOW()
     WHERE intake_semester_id = :termId AND admission_session_id IS NULL`,
    { replacements: { cycleId: cycle.id, termId: term.id }, type: QueryTypes.UPDATE, transaction },
  );
  await audit(actorId, 'ADMISSION_CYCLE_CREATED', 'AdmissionSession', cycle.id, { code: cycle.code }, transaction);
  return cycle;
}

export async function updateCycle(id: number, values: Partial<CycleValues>, actorId: number | null, transaction: Transaction): Promise<AdmissionSession> {
  const cycle = await getCycle(id, transaction, true);
  if (!['DRAFT', 'UPCOMING'].includes(cycle.status)) throw new AdmissionSetupError('Only draft cycles can be edited.', 409);
  const termId = values.intakeTermId ?? cycle.intakeSemesterId;
  if (!termId) throw new AdmissionSetupError('An intake term is required.', 422, [{ field: 'intakeTermId', message: 'Select an intake term.' }]);
  if (termId !== cycle.intakeSemesterId) {
    const [dependents] = await sequelize.query<{ seatCount: number; offeringCount: number }>(
      `SELECT
         (SELECT COUNT(*) FROM program_admission_sessions WHERE admission_session_id = :id) AS seatCount,
         (SELECT COUNT(*) FROM academic_program_offerings WHERE admission_session_id = :id) AS offeringCount`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    if (Number(dependents.seatCount) || Number(dependents.offeringCount)) {
      throw new AdmissionSetupError('The intake term cannot change after program seats or offerings are linked.', 409);
    }
  }
  const term = await intakeTerm(termId, transaction);
  const merged: CycleValues = {
    code: values.code ?? cycle.code,
    name: values.name ?? cycle.name,
    degreeLevelId: values.degreeLevelId === undefined ? cycle.degreeLevelId : values.degreeLevelId,
    intakeTermId: termId,
    applicationOpenAt: values.applicationOpenAt ?? cycle.applicationOpenAt?.toISOString() ?? `${cycle.applicationStartDate}T00:00:00.000Z`,
    applicationCloseAt: values.applicationCloseAt ?? cycle.applicationCloseAt?.toISOString() ?? `${cycle.applicationEndDate}T00:00:00.000Z`,
    lateCloseAt: values.lateCloseAt === undefined ? cycle.lateCloseAt?.toISOString() ?? null : values.lateCloseAt,
    testStart: values.testStart ?? cycle.testStart?.toISOString() ?? values.applicationCloseAt ?? cycle.applicationEndDate,
    testEnd: values.testEnd ?? cycle.testEnd?.toISOString() ?? values.applicationCloseAt ?? cycle.applicationEndDate,
    meritPublishDate: values.meritPublishDate ?? cycle.meritPublishDate?.toISOString() ?? values.applicationCloseAt ?? cycle.applicationEndDate,
    enrollmentDeadline: values.enrollmentDeadline ?? cycle.enrollmentDeadline?.toISOString() ?? values.applicationCloseAt ?? cycle.applicationEndDate,
    notes: values.notes === undefined ? cycle.description : values.notes,
  };
  const dates = cycleDates(merged);
  await cycle.update({
    code: merged.code,
    name: merged.name,
    academicYear: term.academicYear,
    academicYearId: term.academicYearId,
    intakeSemesterId: term.id,
    degreeLevelId: merged.degreeLevelId ?? null,
    sessionType: sessionType(term),
    ...dates,
    description: merged.notes ?? null,
  }, { transaction });
  await audit(actorId, 'ADMISSION_CYCLE_UPDATED', 'AdmissionSession', id, { changedFields: Object.keys(values) }, transaction);
  return cycle;
}

export async function deleteCycle(id: number, actorId: number | null, transaction: Transaction): Promise<void> {
  const cycle = await getCycle(id, transaction, true);
  const applications = await AdmissionApplication.count({ where: { admissionSessionId: id }, transaction });
  if (applications) throw new AdmissionSetupError('Cycles with applications cannot be deleted; archive the cycle instead.', 409, [{ field: 'applications', message: `${applications} application(s) reference this cycle.` }]);
  const seatRows = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: id }, attributes: ['id'], transaction, lock: transaction.LOCK.UPDATE });
  const seatIds = seatRows.map((seat) => seat.id);
  const [allocations, waitlist] = seatIds.length ? await Promise.all([
    AdmissionSeatAllocation.count({ where: { programAdmissionSessionId: { [Op.in]: seatIds } }, transaction }),
    AdmissionWaitlistEntry.count({ where: { programAdmissionSessionId: { [Op.in]: seatIds } }, transaction }),
  ]) : [0, 0];
  if (allocations || waitlist) throw new AdmissionSetupError('This cycle has seat-allocation history and cannot be deleted; archive it instead.', 409, [{ field: 'references', message: `${allocations} allocation(s) and ${waitlist} waitlist entry/entries reference this cycle.` }]);
  const [dependents] = await sequelize.query<{ curriculumCount: number; batchCount: number }>(
    `SELECT
       (SELECT COUNT(*) FROM curricula WHERE admission_session_id = :id) AS curriculumCount,
       (SELECT COUNT(*) FROM batches WHERE admission_session_id = :id) AS batchCount`,
    { replacements: { id }, type: QueryTypes.SELECT, transaction },
  );
  if (Number(dependents.curriculumCount) || Number(dependents.batchCount)) {
    throw new AdmissionSetupError('This cycle is linked to academic records and cannot be deleted; archive it instead.', 409, [{ field: 'references', message: 'Curricula or batches reference this cycle.' }]);
  }
  for (const seat of seatRows) await ProgramSeatQuota.destroy({ where: { programAdmissionSessionId: seat.id }, transaction });
  await ProgramAdmissionSession.destroy({ where: { admissionSessionId: id }, transaction });
  await cycle.destroy({ transaction });
  await audit(actorId, 'ADMISSION_CYCLE_DELETED', 'AdmissionSession', id, { code: cycle.code }, transaction);
}

async function seatReadiness(cycleId: number, transaction?: Transaction) {
  const seats = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: cycleId }, transaction });
  const details = [];
  for (const seat of seats) {
    const quotas = await ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: seat.id }, transaction });
    const quotaSum = quotas.reduce((total, quota) => total + Number(quota.seats), 0);
    details.push({
      programId: seat.programId,
      specializationId: seat.specializationId,
      totalSeats: seat.availableSeats,
      quotaSeats: quotaSum,
      valid: seat.availableSeats > 0 && quotaSum === seat.availableSeats,
    });
  }
  const blockers: Array<Record<string, unknown>> = [];
  if (!details.length) blockers.push({ field: 'programSeats', message: 'At least one program must have configured seats.' });
  for (const item of details) {
    if (!item.valid) blockers.push({ field: 'programSeats', programId: item.programId, specializationId: item.specializationId, message: 'Seat total must be positive and quota seats must sum to the total.' });
  }
  return { programs: details, blockers };
}

export async function cycleReadiness(cycleId: number, transaction?: Transaction) {
  const cycle = await getCycle(cycleId, transaction);
  const seats = await seatReadiness(cycleId, transaction);
  const [eligibility, merit] = await Promise.all([
    eligibilityReadinessForCycle(cycleId, transaction),
    meritFormulaReadinessForCycle(cycleId, transaction),
  ]);
  const blockers = [...seats.blockers];
  blockers.push(...eligibility.blockers, ...merit.blockers,
    { field: 'documentChecklist', message: 'Document checklists are not implemented yet; opening remains blocked until Step 3.' },
    { field: 'feeSetup', message: 'Cycle fee setup is not implemented yet; opening remains blocked until Step 3.' },
  );
  return {
    cycleId,
    status: cycle.status.toLowerCase(),
    ready: blockers.length === 0,
    programs: seats.programs,
    checks: {
      seats: seats.blockers.length === 0,
      eligibilityRules: eligibility.blockers.length === 0,
      meritFormula: merit.blockers.length === 0,
      documentChecklist: false,
      feeSetup: false,
    },
    eligibilityPrograms: eligibility.programs,
    meritPrograms: merit.programs,
    blockers,
  };
}

export async function transitionCycle(id: number, target: string, actorId: number | null, transaction: Transaction): Promise<AdmissionSession> {
  const cycle = await getCycle(id, transaction, true);
  const current = cycle.status === 'UPCOMING' ? 'DRAFT' : cycle.status;
  const expected = nextCycleStatus[current];
  if (!cycleStatuses.includes(target as typeof cycleStatuses[number]) || target !== expected) {
    throw new AdmissionSetupError(`Illegal cycle transition from ${current.toLowerCase()} to ${target.toLowerCase()}.`, 409, [{ field: 'status', message: `The only allowed next status is ${expected?.toLowerCase() ?? 'none'}.` }]);
  }
  if (target === 'OPEN') {
    const readiness = await cycleReadiness(id, transaction);
    if (!readiness.ready) throw new AdmissionSetupError('Cycle is not ready to open.', 409, readiness.blockers);
    const timeline = {
      applicationOpenAt: cycle.applicationOpenAt?.toISOString() ?? '',
      applicationCloseAt: cycle.applicationCloseAt?.toISOString() ?? '',
      lateCloseAt: cycle.lateCloseAt?.toISOString() ?? null,
      testStart: cycle.testStart?.toISOString() ?? '',
      testEnd: cycle.testEnd?.toISOString() ?? '',
      meritPublishDate: cycle.meritPublishDate?.toISOString() ?? '',
      enrollmentDeadline: cycle.enrollmentDeadline?.toISOString() ?? '',
    };
    validateCycleDates(timeline);
  }
  if (target === 'ARCHIVED') {
    if (cycle.status === 'OPEN') throw new AdmissionSetupError('Close an open cycle before archiving it.', 409);
  }
  await cycle.update({ status: target, isActive: target === 'OPEN' }, { transaction });
  await audit(actorId, `ADMISSION_CYCLE_${target}`, 'AdmissionSession', id, { fromStatus: current, toStatus: target }, transaction);
  return cycle;
}

export async function cycleSeatSummary(cycleId: number, transaction?: Transaction) {
  await getCycle(cycleId, transaction);
  const rows = await sequelize.query<{
    programId: number; programName: string; specializationId: number | null; specializationName: string | null;
    totalSeats: number; seatsOffered: number; seatsConfirmed: number; quotaSeats: number;
  }>(
    `SELECT pas.program_id AS programId, p.name AS programName, pas.specialization_id AS specializationId,
            spec.name AS specializationName, pas.available_seats AS totalSeats,
            SUM(CASE WHEN alloc.status = 'HELD' THEN 1 ELSE 0 END) AS seatsOffered,
            SUM(CASE WHEN alloc.status = 'CONFIRMED' THEN 1 ELSE 0 END) AS seatsConfirmed,
            COALESCE((SELECT SUM(q.seats) FROM program_seat_quotas q WHERE q.program_admission_session_id = pas.id), 0) AS quotaSeats
     FROM program_admission_sessions pas
     JOIN programs p ON p.id = pas.program_id
     LEFT JOIN academic_specializations spec ON spec.id = pas.specialization_id
     LEFT JOIN admission_seat_allocations alloc ON alloc.program_admission_session_id = pas.id AND alloc.status IN ('HELD', 'CONFIRMED')
     WHERE pas.admission_session_id = :cycleId
     GROUP BY pas.id, pas.program_id, p.name, pas.specialization_id, spec.name, pas.available_seats
     ORDER BY p.name, spec.name`,
    { replacements: { cycleId }, type: QueryTypes.SELECT, transaction },
  );
  return rows.map((row) => ({ ...row, seatsAvailable: Math.max(0, Number(row.totalSeats) - Number(row.seatsOffered) - Number(row.seatsConfirmed)), quotaValid: Number(row.totalSeats) === Number(row.quotaSeats) }));
}

export async function listProgramSeats(input: { cycleId?: number; programId?: number; search?: string; page: number; pageSize: number; sort?: 'cycleId' | 'programId' | 'totalSeats'; direction?: 'asc' | 'desc' }, transaction?: Transaction) {
  const where: Record<string, unknown> = {};
  if (input.cycleId) where.admissionSessionId = input.cycleId;
  if (input.programId) where.programId = input.programId;
  const search = input.search?.trim();
  const result = await ProgramAdmissionSession.findAndCountAll({
    where,
    include: [{
      model: Program,
      as: 'program',
      attributes: ['id', 'code', 'name'],
      required: Boolean(search),
      ...(search ? { where: { [Op.or]: [{ name: { [Op.like]: `%${search}%` } }, { code: { [Op.like]: `%${search}%` } }] } } : {}),
    }],
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
    order: [[
      input.sort === 'programId' ? 'programId' : input.sort === 'totalSeats' ? 'availableSeats' : 'admissionSessionId',
      (input.direction ?? 'desc').toUpperCase(),
    ], ['id', 'ASC']],
    distinct: true,
    transaction,
  });
  const seats = result.rows;
  if (!seats.length) return { data: [], meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
  const ids = seats.map((seat) => seat.id);
  const [quotas, counts] = await Promise.all([
    ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: { [Op.in]: ids } }, order: [['id', 'ASC']], transaction }),
    sequelize.query<{ programAdmissionSessionId: number; seatsOffered: number; seatsConfirmed: number }>(
      `SELECT program_admission_session_id AS programAdmissionSessionId,
              SUM(CASE WHEN status = 'HELD' THEN 1 ELSE 0 END) AS seatsOffered,
              SUM(CASE WHEN status = 'CONFIRMED' THEN 1 ELSE 0 END) AS seatsConfirmed
       FROM admission_seat_allocations
       WHERE program_admission_session_id IN (:ids) AND status IN ('HELD', 'CONFIRMED')
       GROUP BY program_admission_session_id`,
      { replacements: { ids }, type: QueryTypes.SELECT, transaction },
    ),
  ]);
  const cycles = await AdmissionSession.findAll({ where: { id: { [Op.in]: [...new Set(seats.map((seat) => seat.admissionSessionId))] } }, attributes: ['id', 'intakeSemesterId'], transaction });
  const cycleMap = new Map(cycles.map((cycle) => [cycle.id, cycle]));
  const termIds = [...new Set(cycles.map((cycle) => cycle.intakeSemesterId).filter((id): id is number => id != null))];
  const terms = await Semester.findAll({ where: { id: { [Op.in]: termIds } }, attributes: ['id', 'code', 'name'], transaction });
  const programMap = new Map(seats.map((seat) => [seat.programId, seat.get('program') as Program | null]));
  const termMap = new Map(terms.map((term) => [term.id, term]));
  const quotaMap = new Map<number, typeof quotas>();
  for (const quota of quotas) quotaMap.set(quota.programAdmissionSessionId, [...(quotaMap.get(quota.programAdmissionSessionId) ?? []), quota]);
  const countMap = new Map(counts.map((row) => [row.programAdmissionSessionId, row]));
  const data = seats.map((seat) => {
    const countsForSeat = countMap.get(seat.id);
    const quotaRows = quotaMap.get(seat.id) ?? [];
    return {
      id: seat.id,
      cycleId: seat.admissionSessionId,
      intakeTermId: cycleMap.get(seat.admissionSessionId)?.intakeSemesterId ?? null,
      programId: seat.programId,
      programCode: programMap.get(seat.programId)?.code,
      programName: programMap.get(seat.programId)?.name,
      intakeTerm: termMap.get(cycleMap.get(seat.admissionSessionId)?.intakeSemesterId ?? -1)?.get({ plain: true }),
      specializationId: seat.specializationId,
      totalSeats: seat.availableSeats,
      seatsOffered: Number(countsForSeat?.seatsOffered ?? 0),
      seatsConfirmed: Number(countsForSeat?.seatsConfirmed ?? 0),
      unusedSeatRule: quotaRows.some((quota) => quota.releaseAfterRound != null)
        ? { mode: 'CONVERT_AFTER_ROUND', round: quotaRows.find((quota) => quota.releaseAfterRound != null)?.releaseAfterRound }
        : { mode: quotaRows.some((quota) => quota.unusedSeatsPolicy === 'RELEASE_TO_OPEN') ? 'CONVERT_TO_OPEN_MERIT' : 'KEEP' },
      quotas: quotaRows.map((quota) => ({
        id: quota.id,
        quotaTypeId: quota.quotaTypeId,
        quotaCode: quota.quotaCode,
        name: quota.name,
        seats: quota.seats,
        applicantTypes: quota.applicantTypes,
        minimumPercentageOverride: quota.minimumPercentageOverride,
        requiresVerification: quota.requiresVerification,
      })),
      isAvailable: seat.isAvailable,
    };
  });
  return { data, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}

export async function saveProgramSeats(cycleId: number, programId: number, input: {
  specializationId?: number | null;
  totalSeats: number;
  unusedSeatRule: { mode: 'KEEP' | 'CONVERT_AFTER_ROUND'; round?: number };
  quotas: Array<{ quotaTypeId: number; seats: number; applicantTypes?: string[] | null; minimumPercentageOverride?: number | null; requiresVerification?: boolean }>;
}, actorId: number | null, transaction: Transaction, operation: 'create' | 'update') {
  await getCycle(cycleId, transaction, true);
  const program = await Program.findByPk(programId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!program) throw new AdmissionSetupError('Program not found.', 404);
  if (input.specializationId != null) {
    const [specialization] = await sequelize.query<{ id: number }>(
      'SELECT id FROM academic_specializations WHERE id = :id AND program_id = :programId',
      { replacements: { id: input.specializationId, programId }, type: QueryTypes.SELECT, transaction },
    );
    if (!specialization) throw new AdmissionSetupError('Specialization does not belong to this program.', 422, [{ field: 'specializationId', message: 'Select a specialization belonging to the selected program.' }]);
  }
  const quotaTotal = input.quotas.reduce((sum, quota) => sum + quota.seats, 0);
  if (input.totalSeats < 1) throw new AdmissionSetupError('Total seats must be positive.', 422, [{ field: 'totalSeats', message: 'Enter at least one seat.' }]);
  if (quotaTotal !== input.totalSeats) {
    throw new AdmissionSetupError('Quota seats must sum to the program total.', 422, [{ field: 'quotas', message: `Quota seats total ${quotaTotal}; totalSeats is ${input.totalSeats}.` }]);
  }
  const quotaTypeIds = [...new Set(input.quotas.map((quota) => quota.quotaTypeId))];
  if (quotaTypeIds.length !== input.quotas.length) throw new AdmissionSetupError('Each quota type may appear only once.', 422, [{ field: 'quotas', message: 'Remove duplicate quota types.' }]);
  const quotaTypes = await AdmissionQuotaType.findAll({ where: { id: { [Op.in]: quotaTypeIds }, isActive: true }, transaction, lock: transaction.LOCK.UPDATE });
  if (quotaTypes.length !== quotaTypeIds.length) throw new AdmissionSetupError('One or more quota types are inactive or not found.', 422, [{ field: 'quotas', message: 'Select active quota types.' }]);
  const typeById = new Map(quotaTypes.map((quotaType) => [quotaType.id, quotaType]));
  const existing = await ProgramAdmissionSession.findOne({
    where: { admissionSessionId: cycleId, programId, specializationId: input.specializationId ?? null },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (operation === 'create' && existing) throw new AdmissionSetupError('Program seats already exist for this cycle, program, and specialization.', 409);
  if (operation === 'update' && !existing) throw new AdmissionSetupError('Program seat row not found.', 404);
  const allocationCounts = existing ? await AdmissionSeatAllocation.count({
    where: { programAdmissionSessionId: existing.id, status: { [Op.in]: ['HELD', 'CONFIRMED'] } },
    transaction,
  }) : 0;
  if (input.totalSeats < allocationCounts) throw new AdmissionSetupError('Total seats cannot be lower than seats already offered or confirmed.', 409, [{ field: 'totalSeats', message: `${allocationCounts} seats are already held or confirmed.` }]);
  if (existing) {
    for (const quota of input.quotas) {
      const code = typeById.get(quota.quotaTypeId)!.code;
      const used = await AdmissionSeatAllocation.count({
        where: { programAdmissionSessionId: existing.id, quotaCode: code, status: { [Op.in]: ['HELD', 'CONFIRMED'] } },
        transaction,
      });
      if (quota.seats < used) {
        throw new AdmissionSetupError(`Quota ${code} cannot be reduced below its current allocations.`, 409, [{ field: 'quotas', quotaCode: code, message: `${used} seats are already held or confirmed in this quota.` }]);
      }
    }
  }
  const seat = existing ?? await ProgramAdmissionSession.create({
    programId,
    admissionSessionId: cycleId,
    specializationId: input.specializationId ?? null,
    applicationFee: null,
    availableSeats: input.totalSeats,
    isAvailable: false,
    paymentTiming: 'AFTER_SUBMISSION',
  }, { transaction });
  if (existing) await seat.update({ availableSeats: input.totalSeats, isAvailable: false }, { transaction });
  const existingQuotas = await ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: seat.id }, transaction, lock: transaction.LOCK.UPDATE });
  const submittedCodes = new Set(input.quotas.map((quota) => typeById.get(quota.quotaTypeId)!.code));
  for (const oldQuota of existingQuotas) {
    if (submittedCodes.has(oldQuota.quotaCode)) continue;
    const allocations = await AdmissionSeatAllocation.count({ where: { programAdmissionSessionId: seat.id, quotaCode: oldQuota.quotaCode }, transaction });
    if (allocations) throw new AdmissionSetupError(`Quota ${oldQuota.quotaCode} cannot be removed because allocation history exists.`, 409, [{ field: 'quotas', message: 'Keep the quota type or retain it with zero seats.' }]);
    await oldQuota.destroy({ transaction });
  }
  const policy = input.unusedSeatRule.mode === 'KEEP' ? 'LAPSE' : 'RELEASE_TO_OPEN';
  const round = input.unusedSeatRule.mode === 'CONVERT_AFTER_ROUND' ? input.unusedSeatRule.round ?? null : null;
  for (const quotaInput of input.quotas) {
    const quotaType = typeById.get(quotaInput.quotaTypeId)!;
    const values = {
      quotaTypeId: quotaType.id,
      quotaCode: quotaType.code,
      name: quotaType.name,
      seats: quotaInput.seats,
      applicantTypes: quotaInput.applicantTypes ?? null,
      minimumPercentageOverride: quotaInput.minimumPercentageOverride ?? null,
      requiresVerification: quotaInput.requiresVerification ?? true,
      unusedSeatsPolicy: policy,
      releaseUnusedFrom: null,
      releaseAfterRound: round,
    };
    const old = existingQuotas.find((quota) => quota.quotaCode === quotaType.code);
    if (old) await old.update(values, { transaction });
    else await ProgramSeatQuota.create({ ...values, programAdmissionSessionId: seat.id }, { transaction });
  }
  await sequelize.query(
    `UPDATE academic_program_offerings
     SET admission_session_id = :cycleId,
         seats = (
           SELECT COALESCE(SUM(pas.available_seats), 0)
           FROM program_admission_sessions pas
           WHERE pas.admission_session_id = :cycleId AND pas.program_id = :programId
         ),
         updated_at = NOW()
     WHERE program_id = :programId AND intake_semester_id = (SELECT intake_semester_id FROM admission_sessions WHERE id = :cycleId)`,
    { replacements: { cycleId, programId, totalSeats: input.totalSeats }, type: QueryTypes.UPDATE, transaction },
  );
  await audit(actorId, existing ? 'ADMISSION_PROGRAM_SEATS_UPDATED' : 'ADMISSION_PROGRAM_SEATS_CREATED', 'ProgramAdmissionSession', seat.id, {
    cycleId,
    programId,
    specializationId: input.specializationId ?? null,
    totalSeats: input.totalSeats,
    unusedSeatRule: input.unusedSeatRule,
    quotas: input.quotas.map((quota) => ({ quotaTypeId: quota.quotaTypeId, seats: quota.seats })),
  }, transaction);
  return seat.id;
}

export async function deleteProgramSeats(id: number, actorId: number | null, transaction: Transaction): Promise<void> {
  const seat = await ProgramAdmissionSession.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!seat) throw new AdmissionSetupError('Program seat row not found.', 404);
  const [applications, allocations, waitlist] = await Promise.all([
    AdmissionApplication.count({ where: { programAdmissionSessionId: id }, transaction }),
    AdmissionSeatAllocation.count({ where: { programAdmissionSessionId: id }, transaction }),
    AdmissionWaitlistEntry.count({ where: { programAdmissionSessionId: id }, transaction }),
  ]);
  if (applications || allocations || waitlist) throw new AdmissionSetupError('Program seats with application or allocation history cannot be deleted.', 409, [{ field: 'references', message: `${applications} application(s), ${allocations} allocation(s), and ${waitlist} waitlist entry/entries reference this seat row.` }]);
  await ProgramSeatQuota.destroy({ where: { programAdmissionSessionId: id }, transaction });
  await sequelize.query('UPDATE academic_program_offerings SET admission_session_id = NULL, seats = 0, updated_at = NOW() WHERE admission_session_id = :cycleId AND program_id = :programId', {
    replacements: { cycleId: seat.admissionSessionId, programId: seat.programId }, type: QueryTypes.UPDATE, transaction,
  });
  await seat.destroy({ transaction });
  await audit(actorId, 'ADMISSION_PROGRAM_SEATS_DELETED', 'ProgramAdmissionSession', id, { cycleId: seat.admissionSessionId, programId: seat.programId }, transaction);
}

export async function cycleLookupData() {
  const [terms, programs, specializations, degreeLevels, activeQuotaTypes] = await Promise.all([
    sequelize.query<Record<string, unknown>>('SELECT id, code, name, academic_year_id AS academicYearId, season, start_date AS startDate, end_date AS endDate FROM semesters ORDER BY start_date DESC, id DESC', { type: QueryTypes.SELECT }),
    sequelize.query<Record<string, unknown>>('SELECT id, code, name, degree_level_id AS degreeLevelId FROM programs WHERE is_active = 1 ORDER BY name', { type: QueryTypes.SELECT }),
    sequelize.query<Record<string, unknown>>("SELECT id, program_id AS programId, code, name FROM academic_specializations WHERE status = 'ACTIVE' ORDER BY name", { type: QueryTypes.SELECT }),
    sequelize.query<Record<string, unknown>>('SELECT id, code, name FROM degree_levels ORDER BY name', { type: QueryTypes.SELECT }),
    AdmissionQuotaType.findAll({ where: { isActive: true }, order: [['priority', 'ASC'], ['name', 'ASC']] }),
  ]);
  return { terms, programs, specializations, degreeLevels, quotaTypes: activeQuotaTypes, statuses: cycleStatuses.map((status) => status.toLowerCase()) };
}

export async function getProgramSeat(id: number, transaction?: Transaction) {
  const row = await ProgramAdmissionSession.findByPk(id, { transaction });
  if (!row) throw new AdmissionSetupError('Program seat row not found.', 404);
  const seats = await listProgramSeats({ cycleId: row.admissionSessionId, programId: row.programId, page: 1, pageSize: 100 }, transaction);
  return seats.data.find((seat) => seat.id === id) ?? null;
}

export async function listQuotaTypes(input: { search?: string; active?: boolean; page: number; pageSize: number; sort?: 'priority' | 'name' | 'code'; direction?: 'asc' | 'desc' }) {
  const where: Record<string | symbol, unknown> = {};
  if (input.active !== undefined) where.isActive = input.active;
  if (input.search) where[Op.or] = [{ name: { [Op.like]: `%${input.search}%` } }, { code: { [Op.like]: `%${input.search}%` } }];
  const result = await AdmissionQuotaType.findAndCountAll({
    where,
    limit: input.pageSize,
    offset: (input.page - 1) * input.pageSize,
    order: [[input.sort ?? 'priority', (input.direction ?? 'asc').toUpperCase()], ['id', 'ASC']],
  });
  return { data: result.rows, meta: { total: result.count, page: input.page, pageSize: input.pageSize } };
}
export async function createQuotaType(input: { code: string; name: string; priority?: number; description?: string | null; isActive?: boolean }, actorId: number | null, transaction: Transaction) {
  const row = await AdmissionQuotaType.create({ ...input, createdBy: actorId, updatedBy: actorId }, { transaction });
  await audit(actorId, 'ADMISSION_QUOTA_TYPE_CREATED', 'AdmissionQuotaType', row.id, { code: row.code }, transaction);
  return row;
}

export async function getQuotaType(id: number) {
  const row = await AdmissionQuotaType.findByPk(id);
  if (!row) throw new AdmissionSetupError('Quota type not found.', 404);
  return row;
}

export async function updateQuotaType(id: number, input: Partial<{ code: string; name: string; priority: number; description: string | null; isActive: boolean }>, actorId: number | null, transaction: Transaction) {
  const row = await AdmissionQuotaType.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!row) throw new AdmissionSetupError('Quota type not found.', 404);
  if (input.code && input.code !== row.code) {
    const used = await ProgramSeatQuota.count({ where: { quotaTypeId: id }, transaction });
    if (used) throw new AdmissionSetupError('A quota type code cannot change after it is used by program seats.', 409);
  }
  await row.update({ ...input, updatedBy: actorId }, { transaction });
  await audit(actorId, 'ADMISSION_QUOTA_TYPE_UPDATED', 'AdmissionQuotaType', id, { changedFields: Object.keys(input) }, transaction);
  return row;
}

export async function deleteQuotaType(id: number, actorId: number | null, transaction: Transaction) {
  const row = await AdmissionQuotaType.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!row) throw new AdmissionSetupError('Quota type not found.', 404);
  const used = await ProgramSeatQuota.count({ where: { quotaTypeId: id }, transaction });
  if (used || row.code === 'OPEN_MERIT') throw new AdmissionSetupError('Quota types in use, including Open Merit, cannot be deleted.', 409, [{ field: 'quotaType', message: 'Deactivate the quota type instead.' }]);
  await row.destroy({ transaction });
  await audit(actorId, 'ADMISSION_QUOTA_TYPE_DELETED', 'AdmissionQuotaType', id, { code: row.code }, transaction);
}

export async function cloneCycle(sourceId: number, values: CycleValues, actorId: number | null, transaction: Transaction) {
  const source = await getCycle(sourceId, transaction, true);
  const clone = await createCycle(values, actorId, transaction);
  const sourceSeats = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: sourceId }, transaction, lock: transaction.LOCK.UPDATE });
  const copiedProgramSeats: Array<{ programId: number; specializationId: number | null; totalSeats: number; quotaCount: number }> = [];
  for (const sourceSeat of sourceSeats) {
    const newSeat = await ProgramAdmissionSession.create({
      programId: sourceSeat.programId,
      admissionSessionId: clone.id,
      specializationId: sourceSeat.specializationId,
      applicationFee: sourceSeat.applicationFee,
      applicationFeeCurrency: sourceSeat.applicationFeeCurrency,
      availableSeats: sourceSeat.availableSeats,
      minimumPercentage: sourceSeat.minimumPercentage,
      eligibilityDescription: sourceSeat.eligibilityDescription,
      requiredQualifications: sourceSeat.requiredQualifications,
      requiredDocuments: sourceSeat.requiredDocuments,
      isAvailable: false,
      paymentTiming: sourceSeat.paymentTiming,
      curriculumVersionId: sourceSeat.curriculumVersionId,
      offerValidityDays: sourceSeat.offerValidityDays,
      waitlistEnabled: sourceSeat.waitlistEnabled,
      autoPromoteWaitlist: sourceSeat.autoPromoteWaitlist,
      strictAdmissionControls: sourceSeat.strictAdmissionControls,
    }, { transaction });
    const quotas = await ProgramSeatQuota.findAll({ where: { programAdmissionSessionId: sourceSeat.id }, transaction });
    copiedProgramSeats.push({ programId: sourceSeat.programId, specializationId: sourceSeat.specializationId, totalSeats: sourceSeat.availableSeats, quotaCount: quotas.length });
    for (const quota of quotas) {
      await ProgramSeatQuota.create({
        programAdmissionSessionId: newSeat.id,
        quotaCode: quota.quotaCode,
        quotaTypeId: quota.quotaTypeId,
        name: quota.name,
        seats: quota.seats,
        applicantTypes: quota.applicantTypes,
        minimumPercentageOverride: quota.minimumPercentageOverride,
        requiresVerification: quota.requiresVerification,
        unusedSeatsPolicy: quota.unusedSeatsPolicy,
        releaseUnusedFrom: quota.releaseUnusedFrom,
        releaseAfterRound: quota.releaseAfterRound,
      }, { transaction });
    }
  }
  await audit(actorId, 'ADMISSION_CYCLE_CLONED', 'AdmissionSession', clone.id, { sourceCycleId: source.id, copiedProgramSeats }, transaction);
  return clone;
}

export function mapUnknownError(error: unknown): AdmissionSetupError | null {
  if (error instanceof AdmissionSetupError) return error;
  if (error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'SequelizeUniqueConstraintError') {
    return new AdmissionSetupError('A cycle or quota type conflicts with an existing unique value.', 409);
  }
  return null;
}
