import type { Request, Response } from 'express';
import { z } from 'zod';
import { Op, QueryTypes, Transaction } from 'sequelize';
import { AcademicCalendarEvent, AcademicYear, Semester } from '../../../../models/index.js';
import { sequelize } from '../../../../db/connection.js';
import { currentAcademicWindows, ACADEMIC_WINDOW_TYPES } from '../services/academicCalendarService.js';
import { listBooleanFilter, listMeta, parseListQuery } from '../../../../lib/listQuery.js';

const statuses = z.enum(['DRAFT', 'UPCOMING', 'ACTIVE', 'COMPLETED', 'ARCHIVED']);
const eventTypes = z.enum(['ADMISSION_DEADLINE', 'REGISTRATION', 'ORIENTATION', 'CLASSES_BEGIN', 'MIDTERM_EXAM', 'FINAL_EXAM', 'RESULT_ANNOUNCEMENT', 'HOLIDAY', 'UNIVERSITY_EVENT', 'OTHER']);
const visibility = z.enum(['PUBLIC', 'STUDENTS', 'STAFF', 'ADMIN']);
const yearSchema = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(120), startDate: z.string().date(), endDate: z.string().date(), status: statuses.optional(), isActive: z.boolean().optional(), isCurrent: z.boolean().optional(), description: z.string().trim().max(5000).nullable().optional() }).strict();
const semesterSchema = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(120), sequenceNumber: z.coerce.number().int().positive(), termType: z.enum(['REGULAR', 'SUMMER']).optional(), season: z.enum(['FALL', 'SPRING', 'SUMMER', 'WINTER']).nullable().optional(), startDate: z.string().date(), endDate: z.string().date(), registrationStart: z.string().date().nullable().optional(), registrationEnd: z.string().date().nullable().optional(), teachingStart: z.string().date().nullable().optional(), teachingEnd: z.string().date().nullable().optional(), examinationStart: z.string().date().nullable().optional(), examinationEnd: z.string().date().nullable().optional(), status: statuses.optional(), isActive: z.boolean().optional(), isCurrent: z.boolean().optional(), description: z.string().trim().max(5000).nullable().optional() }).strict();
const eventSchema = z.object({ academicYearId: z.coerce.number().int().positive(), semesterId: z.coerce.number().int().positive().nullable().optional(), title: z.string().trim().min(2).max(180), description: z.string().trim().max(5000).nullable().optional(), eventType: eventTypes, windowType: z.enum(ACADEMIC_WINDOW_TYPES).nullable().optional(), startsAt: z.string().datetime({ offset: true }), endsAt: z.string().datetime({ offset: true }), location: z.string().trim().max(180).nullable().optional(), isAllDay: z.boolean().optional(), isPublished: z.boolean().optional(), visibility: visibility.optional() }).strict();
const id = (request: Request): string | undefined => typeof request.params.id === 'string' ? request.params.id : undefined;
const adminId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const fail = (response: Response, message: string, errors: unknown = [], status = 400): void => { response.status(status).json({ success: false, message, errors }); };
const dateBefore = (start: string, end: string): boolean => start < end;
const within = (start: string, end: string, outerStart: string, outerEnd: string): boolean => start >= outerStart && end <= outerEnd;
const dateBeforeOrEqual = (start: string, end: string): boolean => start <= end;
const transitions: Record<string, string[]> = { DRAFT: ['DRAFT', 'UPCOMING', 'ARCHIVED'], UPCOMING: ['UPCOMING', 'ACTIVE', 'ARCHIVED'], ACTIVE: ['ACTIVE', 'COMPLETED'], COMPLETED: ['COMPLETED', 'ARCHIVED'], ARCHIVED: ['ARCHIVED'] };
function checkTransition(previous: string, next: string): boolean { return (transitions[previous] ?? []).includes(next); }
function periodError(data: z.infer<typeof semesterSchema>): string | null {
  if (!dateBefore(data.startDate, data.endDate)) return 'Semester start date must be before end date';
  const periods: Array<[string | null | undefined, string | null | undefined, string]> = [[data.registrationStart, data.registrationEnd, 'Registration'], [data.teachingStart, data.teachingEnd, 'Teaching'], [data.examinationStart, data.examinationEnd, 'Examination']];
  for (const [start, end, label] of periods) { if ((start && !end) || (!start && end)) return `${label} period requires both start and end dates`; if (start && end && !dateBefore(start, end)) return `${label} start date must be before end date`; if (start && end && !within(start, end, data.startDate, data.endDate)) return `${label} period must fit within the semester`; }
  if (data.teachingStart && data.registrationEnd && data.teachingStart < data.registrationEnd) return 'Teaching must begin after registration ends';
  if (data.examinationStart && data.teachingEnd && data.examinationStart < data.teachingEnd) return 'Examination must begin after teaching ends';
  return null;
}
async function yearById(value: number | string): Promise<AcademicYear | null> { return AcademicYear.findByPk(value); }
async function semesterById(value: number | string): Promise<Semester | null> { return Semester.findByPk(value); }
async function checkYearDates(startDate: string, endDate: string, excludeId?: number): Promise<string | null> { if (!dateBefore(startDate, endDate)) return 'Academic year start date must be before end date'; const rows = await AcademicYear.findAll(); if (rows.some((row) => row.id !== excludeId && startDate <= row.endDate && endDate >= row.startDate)) return 'Academic year dates overlap an existing academic year'; return null; }
async function checkSemesterConflicts(academicYearId: number, code: string, sequenceNumber: number, startDate: string, endDate: string, excludeId?: number): Promise<string | null> { const duplicate = await Semester.findOne({ where: { academicYearId, [Op.or]: [{ code }, { sequenceNumber }], ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}) } }); if (duplicate?.code === code) return 'Semester code already exists in this academic year'; if (duplicate?.sequenceNumber === sequenceNumber) return 'Semester sequence number already exists in this academic year'; const overlapping = await Semester.findOne({ where: { academicYearId, startDate: { [Op.lte]: endDate }, endDate: { [Op.gte]: startDate }, ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}) } }); return overlapping ? 'Semester dates overlap another semester in this academic year' : null; }


/** A summer term is always the SUMMER season; a regular term cannot be a summer season. */
function seasonProblem(termType: string | undefined, season: string | null | undefined): { problem: string | null; season: string | null | undefined } {
  if (termType === 'SUMMER') { if (season && season !== 'SUMMER') return { problem: 'A summer term must use the SUMMER season', season }; return { problem: null, season: 'SUMMER' }; }
  if (season === 'SUMMER') return { problem: 'A SUMMER season requires the SUMMER term type', season };
  return { problem: null, season };
}
async function seasonTaken(academicYearId: number, season: string | null | undefined, excludeId?: number): Promise<boolean> { return Boolean(season) && Boolean(await Semester.findOne({ where: { academicYearId, season, ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}) } })); }
const weeksBetween = (start: string, end: string): number => Math.round(((new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86400000 + 1) / 7 * 10) / 10;
/** Non-blocking HEC checks: regular terms need at least 16 teaching weeks, summer terms run 8-9 weeks. */
function teachingWeekWarnings(data: { termType?: string; teachingStart?: string | null; teachingEnd?: string | null }): string[] {
  if (!data.teachingStart || !data.teachingEnd) return [];
  const weeks = weeksBetween(data.teachingStart, data.teachingEnd);
  if (data.termType === 'SUMMER') return weeks < 8 || weeks > 9 ? [`HEC summer terms normally run 8-9 weeks; this one has ${weeks} teaching weeks`] : [];
  return weeks < 16 ? [`HEC expects at least 16 teaching weeks in a regular semester; this one has ${weeks}`] : [];
}

export async function adminAcademicYears(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'startDate', 'endDate', 'status', 'createdAt'],
    defaultSort: [['startDate', 'DESC']],
    filters: z.object({ status: statuses.optional(), isActive: listBooleanFilter.optional() }).strict(),
  });
  const result = await AcademicYear.findAndCountAll({
    where: { ...query.filters, ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }] } : {}) },
    include: [{ model: Semester, as: 'semesters' }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Academic years retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function getAcademicYear(request: Request, response: Response): Promise<void> { const row = await AcademicYear.findByPk(id(request), { include: [{ model: Semester, as: 'semesters' }] }); if (!row) { response.status(404).json({ success: false, message: 'Academic year not found', errors: [] }); return; } response.json({ success: true, message: 'Academic year retrieved', data: row }); }
export async function createAcademicYear(request: Request, response: Response): Promise<void> { const parsed = yearSchema.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid academic year details', parsed.error.issues); const dateError = await checkYearDates(parsed.data.startDate, parsed.data.endDate); if (dateError) return fail(response, dateError); const duplicate = await AcademicYear.findOne({ where: { code: parsed.data.code } }); if (duplicate) return fail(response, 'Academic year code already exists', [], 409); const row = await sequelize.transaction(async (transaction) => { if (parsed.data.isCurrent) await AcademicYear.update({ isCurrent: false }, { where: { isCurrent: true }, transaction }); return AcademicYear.create({ ...parsed.data, createdBy: adminId(request), updatedBy: adminId(request) }, { transaction }); }); response.status(201).json({ success: true, message: 'Academic year created', data: row }); }
export async function updateAcademicYear(request: Request, response: Response): Promise<void> { const row = await AcademicYear.findByPk(id(request)); if (!row) { response.status(404).json({ success: false, message: 'Academic year not found', errors: [] }); return; } const parsed = yearSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return fail(response, 'Invalid academic year details', parsed.success ? [] : parsed.error.issues); const startDate = parsed.data.startDate ?? row.startDate; const endDate = parsed.data.endDate ?? row.endDate; const dateError = await checkYearDates(startDate, endDate, row.id); if (dateError) return fail(response, dateError); if (parsed.data.status && !checkTransition(row.status, parsed.data.status)) return fail(response, `Invalid academic year status transition from ${row.status} to ${parsed.data.status}`); await sequelize.transaction(async (transaction) => { if (parsed.data.isCurrent) await AcademicYear.update({ isCurrent: false }, { where: { isCurrent: true, id: { [Op.ne]: row.id } }, transaction }); await row.update({ ...parsed.data, updatedBy: adminId(request) }, { transaction }); }); response.json({ success: true, message: 'Academic year updated', data: row }); }
export async function deleteAcademicYear(request: Request, response: Response): Promise<void> { const row = await AcademicYear.findByPk(id(request)); if (!row) { response.status(404).json({ success: false, message: 'Academic year not found', errors: [] }); return; } const [semesterCount, eventCount] = await Promise.all([Semester.count({ where: { academicYearId: row.id } }), AcademicCalendarEvent.count({ where: { academicYearId: row.id } })]); if (semesterCount || eventCount) { response.status(409).json({ success: false, message: 'Academic year cannot be deleted because it has dependent semesters or calendar events. Deactivate or archive it instead.', errors: [{ semesterCount, eventCount }] }); return; } await row.destroy(); response.json({ success: true, message: 'Academic year deleted', data: null }); }

export async function adminSemesters(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'startDate', 'endDate', 'sequenceNumber', 'status'],
    defaultSort: [['startDate', 'ASC']],
    filters: z.object({
      academicYearId: z.coerce.number().int().positive().optional(),
      status: statuses.optional(),
      termType: z.enum(['REGULAR', 'SUMMER']).optional(),
      season: z.enum(['FALL', 'SPRING', 'SUMMER', 'WINTER']).optional(),
      isActive: listBooleanFilter.optional(),
    }).strict(),
  });
  const pathYearId = request.path.includes('/academic-years/') && typeof request.params.id === 'string' ? Number(request.params.id) : undefined;
  const filters = { ...query.filters, ...(pathYearId ? { academicYearId: pathYearId } : {}) };
  const result = await Semester.findAndCountAll({
    where: {
      ...filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [{ model: AcademicYear, as: 'academicYear' }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  response.json({ success: true, message: 'Semesters retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function getSemester(request: Request, response: Response): Promise<void> { const row = await Semester.findByPk(id(request), { include: [{ model: AcademicYear, as: 'academicYear' }] }); if (!row) { response.status(404).json({ success: false, message: 'Semester not found', errors: [] }); return; } response.json({ success: true, message: 'Semester retrieved', data: row }); }
export async function createSemester(request: Request, response: Response): Promise<void> {
  const parsed = semesterSchema.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid semester details', parsed.error.issues);
  const year = await yearById(typeof request.params.id === 'string' ? request.params.id : ''); if (!year) { response.status(404).json({ success: false, message: 'Academic year not found', errors: [] }); return; }
  if (!within(parsed.data.startDate, parsed.data.endDate, year.startDate, year.endDate)) return fail(response, 'Semester dates must fit within the academic year');
  const periodErrorMessage = periodError(parsed.data); if (periodErrorMessage) return fail(response, periodErrorMessage);
  const seasonCheck = seasonProblem(parsed.data.termType, parsed.data.season); if (seasonCheck.problem) return fail(response, seasonCheck.problem);
  if (await seasonTaken(year.id, seasonCheck.season)) return fail(response, `The academic year already has a ${seasonCheck.season} semester`, [], 409);
  const conflict = await checkSemesterConflicts(year.id, parsed.data.code, parsed.data.sequenceNumber, parsed.data.startDate, parsed.data.endDate); if (conflict) return fail(response, conflict, [], conflict.includes('already exists') ? 409 : 400);
  const row = await sequelize.transaction(async (transaction) => { if (parsed.data.isCurrent) await Semester.update({ isCurrent: false }, { where: { isCurrent: true }, transaction }); return Semester.create({ ...parsed.data, season: seasonCheck.season ?? null, academicYearId: year.id, createdBy: adminId(request), updatedBy: adminId(request) }, { transaction }); });
  response.status(201).json({ success: true, message: 'Semester created', data: row, warnings: teachingWeekWarnings(parsed.data) });
}
export async function updateSemester(request: Request, response: Response): Promise<void> {
  const row = await Semester.findByPk(id(request)); if (!row) { response.status(404).json({ success: false, message: 'Semester not found', errors: [] }); return; }
  const parsed = semesterSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return fail(response, 'Invalid semester details', parsed.success ? [] : parsed.error.issues);
  const year = await yearById(row.academicYearId); if (!year) return fail(response, 'Academic year not found');
  const merged = { ...row.toJSON(), ...parsed.data } as z.infer<typeof semesterSchema>;
  if (!within(merged.startDate, merged.endDate, year.startDate, year.endDate)) return fail(response, 'Semester dates must fit within the academic year');
  const periodErrorMessage = periodError(merged); if (periodErrorMessage) return fail(response, periodErrorMessage);
  const seasonCheck = seasonProblem(merged.termType, merged.season); if (seasonCheck.problem) return fail(response, seasonCheck.problem);
  if ((parsed.data.season !== undefined || parsed.data.termType !== undefined) && await seasonTaken(row.academicYearId, seasonCheck.season, row.id)) return fail(response, `The academic year already has a ${seasonCheck.season} semester`, [], 409);
  const conflict = await checkSemesterConflicts(row.academicYearId, merged.code, merged.sequenceNumber, merged.startDate, merged.endDate, row.id); if (conflict) return fail(response, conflict, [], conflict.includes('already exists') ? 409 : 400);
  if (parsed.data.status && !checkTransition(row.status, parsed.data.status)) return fail(response, `Invalid semester status transition from ${row.status} to ${parsed.data.status}`);
  await sequelize.transaction(async (transaction) => { if (parsed.data.isCurrent) await Semester.update({ isCurrent: false }, { where: { isCurrent: true, id: { [Op.ne]: row.id } }, transaction }); await row.update({ ...parsed.data, ...(parsed.data.season !== undefined || parsed.data.termType !== undefined ? { season: seasonCheck.season ?? null } : {}), updatedBy: adminId(request) }, { transaction }); });
  response.json({ success: true, message: 'Semester updated', data: row, warnings: teachingWeekWarnings(merged) });
}

const eventInclude = [{ model: AcademicYear, as: 'academicYear' }, { model: Semester, as: 'semester', required: false }];
export async function adminCalendarEvents(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['title', 'eventType', 'startsAt', 'endsAt', 'createdAt'],
    defaultSort: [['startsAt', 'ASC']],
    filters: z.object({
      academicYearId: z.coerce.number().int().positive().optional(),
      semesterId: z.coerce.number().int().positive().optional(),
      eventType: eventTypes.optional(),
      windowType: z.enum(ACADEMIC_WINDOW_TYPES).optional(),
      visibility: visibility.optional(),
      isPublished: listBooleanFilter.optional(),
    }).strict(),
  });
  const result = await AcademicCalendarEvent.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ title: { [Op.like]: `%${query.q}%` } }, { description: { [Op.like]: `%${query.q}%` } }, { location: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: eventInclude,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Academic calendar events retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function getCalendarEvent(request: Request, response: Response): Promise<void> { const row = await AcademicCalendarEvent.findByPk(id(request), { include: eventInclude }); if (!row) { response.status(404).json({ success: false, message: 'Academic calendar event not found', errors: [] }); return; } response.json({ success: true, message: 'Academic calendar event retrieved', data: row }); }
async function validateEvent(data: z.infer<typeof eventSchema>): Promise<string | null> { if (!dateBeforeOrEqual(data.startsAt, data.endsAt)) return 'Event start must not be after event end'; const year = await yearById(data.academicYearId); if (!year) return 'Academic year not found'; if (data.semesterId) { const semester = await semesterById(data.semesterId); if (!semester) return 'Semester not found'; if (semester.academicYearId !== year.id) return 'Semester must belong to the selected academic year'; if (new Date(data.startsAt) < new Date(`${semester.startDate}T00:00:00.000Z`) || new Date(data.endsAt) > new Date(`${semester.endDate}T23:59:59.999Z`)) return 'Event dates must fit within the selected semester'; } else if (new Date(data.startsAt) < new Date(`${year.startDate}T00:00:00.000Z`) || new Date(data.endsAt) > new Date(`${year.endDate}T23:59:59.999Z`)) return 'Event dates must fit within the academic year'; return null; }
export async function createCalendarEvent(request: Request, response: Response): Promise<void> { const parsed = eventSchema.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid academic calendar event details', parsed.error.issues); const error = await validateEvent(parsed.data); if (error) return fail(response, error); const row = await AcademicCalendarEvent.create({ ...parsed.data, windowType: parsed.data.windowType ?? null, createdBy: adminId(request), updatedBy: adminId(request) }); response.status(201).json({ success: true, message: 'Academic calendar event created', data: row }); }
export async function updateCalendarEvent(request: Request, response: Response): Promise<void> { const row = await AcademicCalendarEvent.findByPk(id(request)); if (!row) { response.status(404).json({ success: false, message: 'Academic calendar event not found', errors: [] }); return; } const parsed = eventSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return fail(response, 'Invalid academic calendar event details', parsed.success ? [] : parsed.error.issues); if (row.isPublished && ['academicYearId', 'semesterId', 'startsAt', 'endsAt'].some((field) => field in parsed.data)) return fail(response, 'Published event date and academic-period references cannot be changed'); const merged = { ...row.toJSON(), ...parsed.data } as z.infer<typeof eventSchema>; const error = await validateEvent(merged); if (error) return fail(response, error); await row.update({ ...parsed.data, updatedBy: adminId(request) }); response.json({ success: true, message: 'Academic calendar event updated', data: row }); }

export async function publicCalendarEvents(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['title', 'eventType', 'startsAt', 'endsAt', 'createdAt'],
    defaultSort: [['startsAt', 'ASC']],
    filters: z.object({ eventType: eventTypes.optional() }).strict(),
  });
  const result = await AcademicCalendarEvent.findAndCountAll({
    where: {
      isPublished: true,
      visibility: ['PUBLIC', 'STUDENTS'],
      endsAt: { [Op.gte]: new Date() },
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ title: { [Op.like]: `%${query.q}%` } }, { description: { [Op.like]: `%${query.q}%` } }, { eventType: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: eventInclude,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Published academic calendar events retrieved', data: result.rows, meta: listMeta(query, result.count) });
}

export async function currentWindows(request: Request, response: Response): Promise<void> { const semesterId = Number(request.query.semesterId); if (!Number.isInteger(semesterId) || semesterId <= 0) return fail(response, 'semesterId is required'); try { response.json({ success: true, message: 'Current academic windows retrieved', data: await currentAcademicWindows(semesterId) }); } catch (error) { if (error instanceof Error && error.message === 'Semester not found') return fail(response, error.message, [], 404); throw error; } }

export async function activateSemester(request: Request, response: Response): Promise<void> { const semesterId = Number(request.params.id); if (!Number.isInteger(semesterId) || semesterId <= 0) return fail(response, 'Invalid semester id'); const result = await sequelize.transaction(async (transaction) => { const [guard] = await sequelize.query<{ id: number }>('SELECT id FROM academic_active_semester_guard WHERE id = 1 FOR UPDATE', { type: QueryTypes.SELECT, transaction }); if (!guard) throw new Error('Academic semester activation guard is not installed'); const semester = await Semester.findByPk(semesterId, { transaction, lock: Transaction.LOCK.UPDATE }); if (!semester) return null; await Semester.update({ isActive: false }, { where: {}, transaction }); await semester.update({ isActive: true, status: 'ACTIVE', updatedBy: adminId(request) }, { transaction }); await sequelize.query('UPDATE academic_active_semester_guard SET semester_id = :semesterId WHERE id = 1', { replacements: { semesterId }, type: QueryTypes.UPDATE, transaction }); return semester; }); if (!result) return fail(response, 'Semester not found', [], 404); response.json({ success: true, message: 'Semester activated', data: result }); }
