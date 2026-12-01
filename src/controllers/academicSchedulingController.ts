import type { Request, Response } from 'express';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../db/connection.js';
import { actorId, conflict, fail, idSchema, notFound, ok, paramId } from '../lib/apiHelpers.js';
import { listMeta, parseListQuery } from '../lib/listQuery.js';
import { AcademicRoom, AcademicTimetableSlot, InstitutionProfile } from '../models/academicScheduling.js';
import { audit } from '../services/admission/auditLog.js';
import { findTimetableConflict, type TimetableConflict } from '../services/academic/timetablePolicy.js';

const institutionInput = z.object({
  name: z.string().trim().min(1).max(180),
  shortName: z.string().trim().max(50).nullable().optional(),
  code: z.string().trim().min(1).max(40),
  institutionType: z.enum(['UNIVERSITY', 'COLLEGE', 'INSTITUTE']),
  email: z.string().trim().email().max(190),
  phone: z.string().trim().max(40).nullable().optional(),
  website: z.preprocess(
    (value) => value === '' ? null : value,
    z.string().trim().url().max(255).refine((value) => /^https?:\/\//i.test(value), 'Website must use HTTP or HTTPS').nullable().optional(),
  ),
  address: z.string().trim().max(5000).nullable().optional(),
  city: z.string().trim().max(100).nullable().optional(),
  country: z.string().trim().max(100).nullable().optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']),
}).strict();

const roomFields = {
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().max(120).nullable().optional(),
  block: z.string().trim().min(1).max(120),
  floor: z.string().trim().max(30).nullable().optional(),
  type: z.string().trim().min(1).max(80),
  capacity: z.coerce.number().int().positive().max(10000),
  equipment: z.string().trim().max(5000).nullable().optional(),
  area: z.coerce.number().positive().max(999999).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(['AVAILABLE', 'UNDER_MAINTENANCE', 'INACTIVE']).optional(),
};
const createRoomInput = z.object(roomFields).strict();
const updateRoomInput = createRoomInput.partial().strict();

const timeValue = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const timetableFields = {
  sectionInstructorId: idSchema,
  cohortSectionId: idSchema.nullable().optional(),
  roomId: idSchema,
  dayOfWeek: z.enum(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']),
  startTime: timeValue,
  endTime: timeValue,
  classType: z.enum(['LECTURE', 'LAB', 'TUTORIAL']),
};
const createTimetableInput = z.object(timetableFields).strict();
const updateTimetableInput = z.object({
  ...timetableFields,
  status: z.enum(['PLANNED', 'PUBLISHED', 'CANCELLED']).optional(),
  expectedVersion: z.coerce.number().int().nonnegative(),
}).partial().strict();
const bulkTimetableInput = z.object({ slots: z.array(createTimetableInput).min(1).max(500) }).strict();

const actor = (request: Request): number | null => actorId(request) ?? null;

const buildingInput = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(120), status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional() }).strict();
export async function listAcademicBuildings(_request: Request, response: Response): Promise<void> { const rows = await sequelize.query('SELECT * FROM academic_buildings ORDER BY name', { type: QueryTypes.SELECT }); ok(response, 'Academic buildings retrieved', rows); }
export async function createAcademicBuilding(request: Request, response: Response): Promise<void> { const parsed = buildingInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid building', parsed.error.issues); const duplicate = await sequelize.query('SELECT id FROM academic_buildings WHERE code = :code LIMIT 1', { replacements: parsed.data, type: QueryTypes.SELECT }); if (duplicate.length) return conflict(response, 'Building code already exists'); const [id] = await sequelize.query('INSERT INTO academic_buildings (code, name, status, created_by, updated_by, created_at, updated_at) VALUES (:code, :name, COALESCE(:status, \'ACTIVE\'), :actorId, :actorId, NOW(), NOW())', { replacements: { ...parsed.data, actorId: actor(request) }, type: QueryTypes.INSERT }); await audit(actor(request), 'ACADEMIC_BUILDING_CREATED', 'academic_building', id, parsed.data); ok(response, 'Academic building created', { id, ...parsed.data }, {}, 201); }
export async function updateAcademicBuilding(request: Request, response: Response): Promise<void> { const buildingId = paramId(request); const parsed = buildingInput.partial().safeParse(request.body); if (!buildingId || !parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid building', parsed.success ? [] : parsed.error.issues); const [updated] = await sequelize.query('UPDATE academic_buildings SET code = COALESCE(:code, code), name = COALESCE(:name, name), status = COALESCE(:status, status), updated_by = :actorId, updated_at = NOW() WHERE id = :buildingId', { replacements: { ...parsed.data, buildingId, actorId: actor(request) }, type: QueryTypes.UPDATE }); if (!updated) return notFound(response, 'Academic building not found'); await audit(actor(request), 'ACADEMIC_BUILDING_UPDATED', 'academic_building', buildingId, parsed.data); ok(response, 'Academic building updated', { id: buildingId, ...parsed.data }); }
export async function archiveAcademicBuilding(request: Request, response: Response): Promise<void> { const buildingId = paramId(request); if (!buildingId) return fail(response, 'Invalid building id'); const rooms = await sequelize.query('SELECT id FROM academic_rooms WHERE building_id = :buildingId LIMIT 1', { replacements: { buildingId }, type: QueryTypes.SELECT }); if (rooms.length) return conflict(response, 'Building has rooms; archive the rooms or move them before archiving the building'); await sequelize.query("UPDATE academic_buildings SET status = 'ARCHIVED', updated_by = :actorId, updated_at = NOW() WHERE id = :buildingId", { replacements: { buildingId, actorId: actor(request) }, type: QueryTypes.UPDATE }); await audit(actor(request), 'ACADEMIC_BUILDING_ARCHIVED', 'academic_building', buildingId); ok(response, 'Academic building archived', null); }

function roomData(row: AcademicRoom): Record<string, unknown> {
  const data = row.toJSON() as Record<string, unknown>;
  return { ...data, no: row.code };
}

export async function getInstitutionProfile(_request: Request, response: Response): Promise<void> {
  const row = await InstitutionProfile.findByPk(1);
  ok(response, 'Institution profile retrieved', row);
}

export async function updateInstitutionProfile(request: Request, response: Response): Promise<void> {
  const parsed = institutionInput.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid institution profile', parsed.error.issues);
  const profile = await sequelize.transaction(async (transaction) => {
    const row = await InstitutionProfile.findByPk(1, { transaction, lock: transaction.LOCK.UPDATE });
    const data = { ...parsed.data, updatedBy: actor(request) };
    if (row) {
      await row.update(data, { transaction });
      await audit(actor(request), 'INSTITUTION_PROFILE_UPDATED', 'institution_profile', row.id, {}, transaction);
      return row;
    }
    const created = await InstitutionProfile.create({ id: 1, ...data }, { transaction });
    await audit(actor(request), 'INSTITUTION_PROFILE_CREATED', 'institution_profile', created.id, {}, transaction);
    return created;
  });
  ok(response, 'Institution profile saved', profile);
}

export async function listAcademicRooms(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'block', 'floor', 'type', 'capacity', 'status', 'createdAt'],
    defaultSort: [['block', 'ASC'], ['code', 'ASC']],
    filters: z.object({
      status: z.enum(['AVAILABLE', 'UNDER_MAINTENANCE', 'INACTIVE']).optional(),
      type: z.string().trim().min(1).max(80).optional(),
      block: z.string().trim().min(1).max(120).optional(),
    }).strict(),
  });
  const result = await AcademicRoom.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [
        { code: { [Op.like]: `%${query.q}%` } },
        { name: { [Op.like]: `%${query.q}%` } },
        { block: { [Op.like]: `%${query.q}%` } },
        { type: { [Op.like]: `%${query.q}%` } },
      ] } : {}),
    },
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  ok(response, 'Academic rooms retrieved', result.rows.map(roomData), { meta: listMeta(query, result.count) });
}

export async function createAcademicRoom(request: Request, response: Response): Promise<void> {
  const parsed = createRoomInput.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid room details', parsed.error.issues);
  const row = await sequelize.transaction(async (transaction) => {
    const created = await AcademicRoom.create({
      ...parsed.data,
      status: parsed.data.status ?? 'AVAILABLE',
      createdBy: actor(request),
      updatedBy: actor(request),
    }, { transaction });
    await audit(actor(request), 'ACADEMIC_ROOM_CREATED', 'academic_room', created.id, { code: created.code }, transaction);
    return created;
  });
  ok(response, 'Academic room created', roomData(row), {}, 201);
}

export async function updateAcademicRoom(request: Request, response: Response): Promise<void> {
  const row = await AcademicRoom.findByPk(paramId(request));
  if (!row) return notFound(response, 'Academic room not found');
  const parsed = updateRoomInput.safeParse(request.body);
  if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid room details', parsed.success ? [] : parsed.error.issues);
  const transactionResult = await sequelize.transaction(async (transaction) => {
    const locked = await AcademicRoom.findByPk(row.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!locked) return { error: 'Academic room not found' as const };
    const activeSlots = await sequelize.query<{ capacity: number }>(
      `SELECT cos.capacity
       FROM academic_timetable_slots ats
       JOIN section_instructors si ON si.id = ats.section_instructor_id
       JOIN course_offering_sections cos ON cos.id = si.section_id
       WHERE ats.room_id = :roomId AND ats.status IN ('PLANNED', 'PUBLISHED')`,
      { replacements: { roomId: locked.id }, type: QueryTypes.SELECT, transaction },
    );
    if (parsed.data.status && parsed.data.status !== 'AVAILABLE' && activeSlots.length) {
      return { error: 'A room with scheduled timetable slots cannot be made unavailable' as const };
    }
    if (parsed.data.capacity != null && activeSlots.some((slot) => Number(slot.capacity) > parsed.data.capacity!)) {
      return { error: 'Room capacity cannot be reduced below the capacity of an assigned course section' as const };
    }
    await locked.update({ ...parsed.data, updatedBy: actor(request) }, { transaction });
    await audit(actor(request), 'ACADEMIC_ROOM_UPDATED', 'academic_room', locked.id, parsed.data, transaction);
    return { row: locked };
  });
  if ('error' in transactionResult && typeof transactionResult.error === 'string') {
    if (transactionResult.error === 'Academic room not found') return notFound(response, transactionResult.error);
    return conflict(response, transactionResult.error);
  }
  ok(response, 'Academic room updated', roomData(transactionResult.row));
}

interface AssignmentRow {
  semesterId: number;
  semesterStatus: string;
  sectionId: number;
  sectionCapacity: number;
  sectionStatus: string;
  offeringStatus: string;
  programId: number | null;
  employeeId: number;
  employeeStatus: string;
  employeeCategory: string;
  instructorStatus: string;
  assignmentDatesOverlap: number;
}

interface ConflictRow {
  id: number;
  roomId: number;
  employeeId: number;
  offeringSectionId: number;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
}

function normalizeTime(time: string): string {
  return time.slice(0, 5);
}

async function validateSlot(
  candidate: z.infer<typeof createTimetableInput>,
  currentId: number | undefined,
  transaction: Transaction,
): Promise<{ assignment: AssignmentRow; conflict: TimetableConflict | null } | { error: string }> {
  if (candidate.startTime >= candidate.endTime) return { error: 'End time must be later than start time' };
  const [assignment] = await sequelize.query<AssignmentRow>(
    `SELECT co.semester_id AS semesterId, sem.status AS semesterStatus,
            cos.id AS sectionId, cos.capacity AS sectionCapacity, cos.status AS sectionStatus,
            co.status AS offeringStatus, co.program_id AS programId,
            si.employee_id AS employeeId, si.status AS instructorStatus,
            he.status AS employeeStatus, he.category AS employeeCategory,
            (si.start_date <= sem.end_date AND (si.end_date IS NULL OR si.end_date >= sem.start_date)) AS assignmentDatesOverlap
     FROM section_instructors si
     JOIN hr_employees he ON he.id = si.employee_id
     JOIN course_offering_sections cos ON cos.id = si.section_id
     JOIN course_offerings co ON co.id = cos.offering_id
     JOIN semesters sem ON sem.id = co.semester_id
     WHERE si.id = :sectionInstructorId
     FOR UPDATE`,
    { replacements: { sectionInstructorId: candidate.sectionInstructorId }, type: QueryTypes.SELECT, transaction },
  );
  if (!assignment) return { error: 'Instructor assignment not found' };
  await sequelize.query('SELECT id FROM semesters WHERE id = :semesterId FOR UPDATE', {
    replacements: { semesterId: assignment.semesterId }, type: QueryTypes.SELECT, transaction,
  });
  if (!['PLANNED', 'CONFIRMED'].includes(assignment.instructorStatus) || assignment.employeeStatus !== 'ACTIVE' || assignment.employeeCategory !== 'FACULTY') {
    return { error: 'The instructor assignment or employee is not active for teaching' };
  }
  if (assignment.sectionStatus !== 'OPEN' || !['PLANNED', 'OPEN'].includes(assignment.offeringStatus)) {
    return { error: 'The course offering section is not available for scheduling' };
  }
  if (!assignment.assignmentDatesOverlap) {
    return { error: 'The instructor assignment dates do not overlap this semester' };
  }
  if (['COMPLETED', 'ARCHIVED'].includes(assignment.semesterStatus)) {
    return { error: 'Timetable slots cannot be changed in a completed or archived semester' };
  }
  const room = await AcademicRoom.findByPk(candidate.roomId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!room || room.status !== 'AVAILABLE') return { error: 'Room not found or unavailable' };
  let requiredCapacity = Number(assignment.sectionCapacity);
  if (candidate.cohortSectionId != null) {
    if (assignment.programId == null) return { error: 'A cohort section requires a programme-specific course offering' };
    const [cohortSection] = await sequelize.query<{ capacity: number }>(
      `SELECT pcs.capacity
       FROM programme_cohort_sections pcs
       JOIN programme_cohorts pc ON pc.id = pcs.cohort_id
       WHERE pcs.id = :cohortSectionId AND pc.program_id = :programId
         AND pcs.status = 'OPEN' AND pc.status IN ('PLANNED', 'ACTIVE')`,
      { replacements: { cohortSectionId: candidate.cohortSectionId, programId: assignment.programId }, type: QueryTypes.SELECT, transaction },
    );
    if (!cohortSection) return { error: 'Cohort section does not belong to this programme or is inactive' };
    requiredCapacity = Math.max(requiredCapacity, Number(cohortSection.capacity));
  }
  if (room.capacity < requiredCapacity) return { error: `Room capacity must be at least ${requiredCapacity}` };

  const conditions = ['ats.semester_id = :semesterId', 'ats.day_of_week = :dayOfWeek', "ats.status IN ('PLANNED', 'PUBLISHED')"];
  const replacements: Record<string, string | number> = {
    semesterId: assignment.semesterId,
    dayOfWeek: candidate.dayOfWeek,
    startTime: candidate.endTime,
    endTime: candidate.startTime,
  };
  conditions.push('ats.start_time < :startTime', 'ats.end_time > :endTime');
  if (currentId != null) {
    conditions.push('ats.id <> :currentId');
    replacements.currentId = currentId;
  }
  const existing = await sequelize.query<ConflictRow>(
    `SELECT ats.id, ats.room_id AS roomId, si.employee_id AS employeeId,
            si.section_id AS offeringSectionId, ats.day_of_week AS dayOfWeek,
            TIME_FORMAT(ats.start_time, '%H:%i') AS startTime,
            TIME_FORMAT(ats.end_time, '%H:%i') AS endTime
     FROM academic_timetable_slots ats
     JOIN section_instructors si ON si.id = ats.section_instructor_id
     WHERE ${conditions.join(' AND ')}`,
    { replacements, type: QueryTypes.SELECT, transaction },
  );
  const conflictSlot = findTimetableConflict(
    {
      dayOfWeek: candidate.dayOfWeek,
      startTime: candidate.startTime,
      endTime: candidate.endTime,
      roomId: room.id,
      employeeId: assignment.employeeId,
      offeringSectionId: assignment.sectionId,
    },
    existing.map((slot) => ({
      ...slot,
      startTime: normalizeTime(slot.startTime),
      endTime: normalizeTime(slot.endTime),
    })),
    currentId,
  );
  return { assignment, conflict: conflictSlot };
}

const timetableSelect = `SELECT ats.id, ats.semester_id AS semesterId,
  ats.section_instructor_id AS sectionInstructorId, ats.cohort_section_id AS cohortSectionId,
  ats.room_id AS roomId, ats.day_of_week AS dayOfWeek,
  TIME_FORMAT(ats.start_time, '%H:%i') AS startTime, TIME_FORMAT(ats.end_time, '%H:%i') AS endTime,
  ats.class_type AS classType, ats.status, co.program_id AS programId,
  p.code AS programCode, c.code AS courseCode, c.name AS courseName,
  cos.section_code AS offeringSectionCode, pcs.section_code AS cohortSectionCode,
  he.id AS employeeId, he.employee_number AS employeeNumber, he.full_name AS instructorName,
  r.code AS roomCode, r.block AS roomBlock
  FROM academic_timetable_slots ats
  JOIN section_instructors si ON si.id = ats.section_instructor_id
  JOIN hr_employees he ON he.id = si.employee_id
  JOIN course_offering_sections cos ON cos.id = si.section_id
  JOIN course_offerings co ON co.id = cos.offering_id
  JOIN courses c ON c.id = co.course_id
  LEFT JOIN programs p ON p.id = co.program_id
  LEFT JOIN programme_cohort_sections pcs ON pcs.id = ats.cohort_section_id
  JOIN academic_rooms r ON r.id = ats.room_id`;

export async function listTimetableSlots(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    semesterId: idSchema.optional(),
    dayOfWeek: z.enum(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY']).optional(),
    status: z.enum(['PLANNED', 'PUBLISHED', 'CANCELLED']).optional(),
    limit: z.coerce.number().int().positive().max(200).default(100),
    offset: z.coerce.number().int().min(0).default(0),
  }).safeParse(request.query);
  if (!parsed.success) return fail(response, 'Invalid timetable filters', parsed.error.issues);
  const conditions: string[] = [];
  const replacements: Record<string, number | string> = { limit: parsed.data.limit, offset: parsed.data.offset };
  if (parsed.data.semesterId != null) {
    conditions.push('ats.semester_id = :semesterId');
    replacements.semesterId = parsed.data.semesterId;
  }
  if (parsed.data.dayOfWeek) {
    conditions.push('ats.day_of_week = :dayOfWeek');
    replacements.dayOfWeek = parsed.data.dayOfWeek;
  }
  if (parsed.data.status) {
    conditions.push('ats.status = :status');
    replacements.status = parsed.data.status;
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows, countRows] = await Promise.all([
    sequelize.query<Record<string, unknown>>(
      `${timetableSelect} ${where} ORDER BY ats.semester_id DESC, ats.day_of_week, ats.start_time LIMIT :limit OFFSET :offset`,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM academic_timetable_slots ats ${where}`,
      { replacements, type: QueryTypes.SELECT },
    ),
  ]);
  ok(response, 'Timetable slots retrieved', rows, { total: Number(countRows[0]?.total ?? 0), limit: parsed.data.limit, offset: parsed.data.offset });
}

export async function createTimetableSlot(request: Request, response: Response): Promise<void> {
  const parsed = createTimetableInput.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid timetable slot', parsed.error.issues);
  const outcome = await sequelize.transaction(async (transaction) => {
    const checked = await validateSlot(parsed.data, undefined, transaction);
    if ('error' in checked) return checked;
    if (checked.conflict) return { error: `Schedule conflict: ${checked.conflict.resource} is already assigned in slot ${checked.conflict.slotId}` };
    const row = await AcademicTimetableSlot.create({
      ...parsed.data,
      semesterId: checked.assignment.semesterId,
      cohortSectionId: parsed.data.cohortSectionId ?? null,
      status: 'PLANNED',
      createdBy: actor(request),
      updatedBy: actor(request),
    }, { transaction });
    await audit(actor(request), 'ACADEMIC_TIMETABLE_SLOT_CREATED', 'academic_timetable_slot', row.id, {
      semesterId: row.semesterId,
      sectionInstructorId: row.sectionInstructorId,
      roomId: row.roomId,
    }, transaction);
    return { row };
  });
  if (!('row' in outcome)) return conflict(response, outcome.error);
  ok(response, 'Timetable slot created', outcome.row, {}, 201);
}

export async function updateTimetableSlot(request: Request, response: Response): Promise<void> {
  const parsed = updateTimetableInput.safeParse(request.body);
  if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid timetable slot', parsed.success ? [] : parsed.error.issues);
  const outcome = await sequelize.transaction(async (transaction) => {
    const row = await AcademicTimetableSlot.findByPk(paramId(request), { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) return { error: 'Timetable slot not found' as const, status: 404 as const };
    if (parsed.data.expectedVersion === undefined) return { error: 'expectedVersion is required for timetable edits' as const, status: 409 as const };
    if (Number(row.version) !== parsed.data.expectedVersion) return { error: 'Timetable slot was changed by another user; reload before saving' as const, status: 409 as const };
    if (row.status === 'CANCELLED') return { error: 'Cancelled timetable slots cannot be modified' as const };
    if (row.status === 'PUBLISHED' && Object.keys(parsed.data).some((key) => key !== 'status')) {
      return { error: 'Published timetable slots can only be cancelled' as const };
    }
    const candidate = createTimetableInput.safeParse({
      sectionInstructorId: parsed.data.sectionInstructorId ?? row.sectionInstructorId,
      cohortSectionId: parsed.data.cohortSectionId === undefined ? row.cohortSectionId : parsed.data.cohortSectionId,
      roomId: parsed.data.roomId ?? row.roomId,
      dayOfWeek: parsed.data.dayOfWeek ?? row.dayOfWeek,
      startTime: parsed.data.startTime ?? normalizeTime(row.startTime),
      endTime: parsed.data.endTime ?? normalizeTime(row.endTime),
      classType: parsed.data.classType ?? row.classType,
    });
    if (!candidate.success) return { error: 'Invalid timetable slot', status: 400 as const };
    if (parsed.data.status && parsed.data.status !== 'CANCELLED' && parsed.data.status !== row.status) {
      if (row.status !== 'PLANNED' || parsed.data.status !== 'PUBLISHED') {
        return { error: `Invalid timetable status transition from ${row.status} to ${parsed.data.status}`, status: 409 as const };
      }
    }
    if (parsed.data.status === 'CANCELLED') {
      await row.update({ status: 'CANCELLED', updatedBy: actor(request) }, { transaction });
      await audit(actor(request), 'ACADEMIC_TIMETABLE_SLOT_CANCELLED', 'academic_timetable_slot', row.id, {}, transaction);
      return { row };
    }
    const checked = await validateSlot(candidate.data, row.id, transaction);
    if ('error' in checked) return { error: checked.error, status: 409 as const };
    if (checked.conflict) {
      return { error: `Schedule conflict: ${checked.conflict.resource} is already assigned in slot ${checked.conflict.slotId}`, status: 409 as const };
    }
    await row.update({
      ...candidate.data,
      semesterId: checked.assignment.semesterId,
      cohortSectionId: candidate.data.cohortSectionId ?? null,
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      updatedBy: actor(request),
      version: Number(row.version) + 1,
    }, { transaction });
    await audit(actor(request), 'ACADEMIC_TIMETABLE_SLOT_UPDATED', 'academic_timetable_slot', row.id, parsed.data, transaction);
    return { row };
  });
  if ('error' in outcome && typeof outcome.error === 'string') {
    if (outcome.status === 404) return notFound(response, outcome.error);
    if (outcome.status === 400) return fail(response, outcome.error);
    return conflict(response, outcome.error);
  }
  ok(response, 'Timetable slot updated', outcome.row);
}

export async function validateTimetableDraft(request: Request, response: Response): Promise<void> {
  const parsed = bulkTimetableInput.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid timetable draft', parsed.error.issues);
  const conflicts: Array<{ index: number; message: string }> = [];
  await sequelize.transaction(async (transaction) => {
    for (const [index, slot] of parsed.data.slots.entries()) {
      const checked = await validateSlot(slot, undefined, transaction);
      if ('error' in checked) conflicts.push({ index, message: checked.error });
      else if (checked.conflict) conflicts.push({ index, message: `Schedule conflict: ${checked.conflict.resource} is already assigned in slot ${checked.conflict.slotId}` });
    }
  });
  response.json({ success: true, message: conflicts.length ? 'Timetable draft has conflicts' : 'Timetable draft is valid', data: { valid: conflicts.length === 0, conflicts } });
}

export async function cancelTimetableSlot(request: Request, response: Response): Promise<void> {
  const outcome = await sequelize.transaction(async (transaction) => {
    const row = await AcademicTimetableSlot.findByPk(paramId(request), { transaction, lock: transaction.LOCK.UPDATE });
    if (!row) return { error: 'Timetable slot not found' as const };
    if (row.status === 'CANCELLED') return { error: 'Timetable slot is already cancelled' as const };
    await row.update({ status: 'CANCELLED', updatedBy: actor(request) }, { transaction });
    await audit(actor(request), 'ACADEMIC_TIMETABLE_SLOT_CANCELLED', 'academic_timetable_slot', row.id, {}, transaction);
    return { row };
  });
  if ('error' in outcome && typeof outcome.error === 'string') {
    if (outcome.error === 'Timetable slot not found') return notFound(response, outcome.error);
    return conflict(response, outcome.error);
  }
  ok(response, 'Timetable slot cancelled', null);
}
