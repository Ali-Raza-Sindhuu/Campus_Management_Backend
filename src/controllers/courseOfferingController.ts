import type { Request, Response } from 'express';
import { Op, QueryTypes, Transaction } from 'sequelize';
import { z } from 'zod';
import { AdmissionSession, Course, Curriculum, CurriculumCourse, CurriculumElectiveGroup, CurriculumSemester, CurriculumVersion, Department, Program, Semester } from '../models/index.js';
import { CourseOffering, CourseOfferingSection, ProgrammeCohort } from '../models/academicStructure.js';
import { actorId, conflict, fail, idSchema, notFound, ok, paramId, pickKnown } from '../lib/apiHelpers.js';
import { sequelize } from '../db/connection.js';
import { listMeta, parseListQuery } from '../lib/listQuery.js';

const offeringInput = z.object({
  courseId: idSchema, programId: idSchema.nullable().optional(), curriculumVersionId: idSchema.nullable().optional(), admissionSessionId: idSchema.nullable().optional(), semesterId: idSchema, offeringCode: z.string().trim().max(80).nullable().optional(), registrationStart: z.string().date().nullable().optional(), registrationEnd: z.string().date().nullable().optional(), offeringPurpose: z.enum(['REGULAR', 'REPEAT', 'REMEDIAL', 'DEFICIENCY', 'ACCELERATED', 'SPECIAL']).optional(), offeringDepartmentId: idSchema.nullable().optional(),
  status: z.enum(['PLANNED', 'OPEN', 'CLOSED', 'CANCELLED', 'COMPLETED']).optional(), maximumSections: z.coerce.number().int().positive().max(200).nullable().optional(),
  summerExceptionReason: z.string().trim().max(2000).nullable().optional(), notes: z.string().trim().max(5000).nullable().optional(),
}).strict();
const sectionInput = z.object({ sectionCode: z.string().trim().min(1).max(20), sectionName: z.string().trim().min(2).max(120).optional(), capacity: z.coerce.number().int().positive().max(1000), status: z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional() }).strict();
const offeringTransitions: Record<string, string[]> = { PLANNED: ['PLANNED', 'OPEN', 'CANCELLED'], OPEN: ['OPEN', 'CLOSED', 'CANCELLED'], CLOSED: ['CLOSED', 'OPEN', 'COMPLETED'], CANCELLED: ['CANCELLED'], COMPLETED: ['COMPLETED'] };
const include = [{ model: Course, as: 'course', attributes: ['id', 'code', 'name', 'creditHours', 'theoryCreditHours', 'practicalCreditHours', 'courseType', 'isSummerEligible'] }, { model: Semester, as: 'semester', attributes: ['id', 'code', 'name', 'termType', 'season', 'status'] }, { model: CourseOfferingSection, as: 'sections', required: false }];

/** Business rules that tie an offering to the kind of term it runs in. */
async function offeringProblem(data: z.infer<typeof offeringInput>, existing?: CourseOffering): Promise<string | null> {
  const course = await Course.findOne({ where: { id: data.courseId, isActive: true, status: 'ACTIVE' } }); if (!course) return 'Course not found or inactive';
  const semester = await Semester.findByPk(data.semesterId); if (!semester) return 'Semester not found';
  if (!existing && ['COMPLETED', 'ARCHIVED'].includes(semester.status)) return 'Courses cannot be offered in a completed or archived semester';
  if (data.offeringDepartmentId && !(await Department.findOne({ where: { id: data.offeringDepartmentId, isActive: true } }))) return 'Offering department not found or inactive';
  if (data.programId && !(await Program.findOne({ where: { id: data.programId, isActive: true } }))) return 'Programme not found or inactive';
  if (data.admissionSessionId && !(await AdmissionSession.findByPk(data.admissionSessionId))) return 'Admission session not found';
  if (data.curriculumVersionId) { const version = await CurriculumVersion.findByPk(data.curriculumVersionId, { include: [{ model: Curriculum, as: 'curriculum' }] }); if (!version || !['APPROVED', 'PUBLISHED'].includes(version.status)) return 'Curriculum version must be approved or published'; if (data.programId && (version.get('curriculum') as Curriculum).programId !== data.programId) return 'Curriculum version does not belong to the programme'; }
  if (data.registrationStart && data.registrationEnd && data.registrationEnd < data.registrationStart) return 'Registration end must be on or after registration start';
  const purpose = data.offeringPurpose ?? 'REGULAR'; const reason = data.summerExceptionReason?.trim();
  if (semester.termType === 'SUMMER') {
    if (!course.isSummerEligible) return `${course.code} is not marked as summer-eligible`;
    if (purpose === 'REGULAR' && !reason) return 'HEC summer sessions are meant for repeat, remedial or deficiency courses. A regular summer offering needs an exception reason.';
  } else if (reason) return 'An exception reason only applies to offerings in a summer term';
  return null;
}
export async function listOfferings(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['semesterId', 'courseId', 'offeringCode', 'offeringPurpose', 'status', 'createdAt'],
    defaultSort: [['semesterId', 'DESC'], ['courseId', 'ASC']],
    filters: z.object({
      semesterId: idSchema.optional(),
      courseId: idSchema.optional(),
      programId: idSchema.optional(),
      admissionSessionId: idSchema.optional(),
      status: z.enum(['PLANNED', 'OPEN', 'CLOSED', 'CANCELLED', 'COMPLETED']).optional(),
      purpose: z.enum(['REGULAR', 'REPEAT', 'REMEDIAL', 'DEFICIENCY', 'ACCELERATED', 'SPECIAL']).optional(),
      termType: z.enum(['REGULAR', 'SUMMER']).optional(),
    }).strict(),
  });
  const { purpose, termType, ...filters } = query.filters;
  const result = await CourseOffering.findAndCountAll({
    where: {
      ...filters,
      ...(purpose ? { offeringPurpose: purpose } : {}),
      ...(query.q ? { [Op.or]: [{ offeringCode: { [Op.like]: `%${query.q}%` } }, { notes: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: termType ? include.map((item) => item.as === 'semester' ? { ...item, where: { termType } } : item) : include,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  ok(response, 'Course offerings retrieved', result.rows, { meta: listMeta(query, result.count) });
}
export async function listSections(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['semesterStartDate', 'courseCode', 'sectionCode', 'capacity', 'status'],
    defaultSort: [['semesterStartDate', 'DESC'], ['courseCode', 'ASC'], ['sectionCode', 'ASC']],
    filters: z.object({
      semesterId: idSchema.optional(),
      programId: idSchema.optional(),
      programmeId: idSchema.optional(),
      courseId: idSchema.optional(),
      status: z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional(),
    }).strict(),
  });
  const { semesterId, courseId, status } = query.filters;
  const programId = query.filters.programId ?? query.filters.programmeId;
  const conditions = ['1 = 1']; const replacements: Record<string, number | string> = { limit: query.pageSize, offset: query.offset };
  if (semesterId) { conditions.push('co.semester_id = :semesterId'); replacements.semesterId = semesterId; }
  if (programId) { conditions.push('co.program_id = :programId'); replacements.programId = programId; }
  if (courseId) { conditions.push('co.course_id = :courseId'); replacements.courseId = courseId; }
  if (status) { conditions.push('cos.status = :sectionStatus'); replacements.sectionStatus = status; }
  if (query.q) { conditions.push('(cos.section_code LIKE :searchTerm OR cos.section_name LIKE :searchTerm OR c.code LIKE :searchTerm OR c.name LIKE :searchTerm)'); replacements.searchTerm = `%${query.q}%`; }
  const where = conditions.join(' AND ');
  const base = `FROM course_offering_sections cos JOIN course_offerings co ON co.id = cos.offering_id JOIN semesters sem ON sem.id = co.semester_id JOIN courses c ON c.id = co.course_id LEFT JOIN section_instructors si ON si.section_id = cos.id AND si.status IN ('PLANNED','CONFIRMED') LEFT JOIN hr_employees he ON he.id = si.employee_id LEFT JOIN academic_timetable_slots ats ON ats.section_instructor_id = si.id AND ats.status <> 'CANCELLED' LEFT JOIN academic_rooms ar ON ar.id = ats.room_id LEFT JOIN student_course_registrations scr ON scr.section_id = cos.id AND scr.status IN ('REGISTERED','COMPLETED') WHERE ${where}`;
  const sortColumns: Record<string, string> = { semesterStartDate: 'sem.start_date', courseCode: 'c.code', sectionCode: 'cos.section_code', capacity: 'cos.capacity', status: 'cos.status' };
  const orderBy = query.order.map(([field, direction]) => `${sortColumns[field]} ${direction}`).join(', ');
  const [rows, countRows] = await Promise.all([
    sequelize.query<Record<string, unknown>>(`SELECT cos.id, cos.offering_id AS offeringId, cos.section_code AS sectionCode, cos.section_name AS sectionName, cos.capacity, cos.enrolled_count AS enrolledCount, cos.status, co.semester_id AS semesterId, co.program_id AS programmeId, co.course_id AS courseId, c.code AS courseCode, c.name AS courseTitle, sem.code AS semesterCode, COUNT(DISTINCT scr.id) AS enrolled_count_live, MAX(he.id) AS instructorId, MAX(he.employee_number) AS instructorEmployeeNumber, MAX(he.full_name) AS instructorName, MAX(ar.id) AS roomId, MAX(ar.code) AS roomCode ${base} GROUP BY cos.id, co.id, sem.id, c.id ORDER BY ${orderBy} LIMIT :limit OFFSET :offset`, { replacements, type: QueryTypes.SELECT }),
    sequelize.query<{ total: number }>(`SELECT COUNT(DISTINCT cos.id) AS total ${base}`, { replacements, type: QueryTypes.SELECT }),
  ]);
  ok(response, 'Course offering sections retrieved', rows.map((row) => ({ ...row, enrolledCount: Number(row.enrolled_count_live ?? row.enrolledCount ?? 0), instructor: row.instructorId ? { id: Number(row.instructorId), employeeNumber: row.instructorEmployeeNumber, fullName: row.instructorName } : null, room: row.roomId ? { id: Number(row.roomId), code: row.roomCode } : null })), { meta: listMeta(query, Number(countRows[0]?.total ?? 0)) });
}
export async function getOffering(request: Request, response: Response): Promise<void> { const row = await CourseOffering.findByPk(paramId(request), { include }); if (!row) return notFound(response, 'Course offering not found'); ok(response, 'Course offering retrieved', row); }
export async function createOffering(request: Request, response: Response): Promise<void> {
  const parsed = offeringInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid course offering', parsed.error.issues);
  if (parsed.data.status && parsed.data.status !== 'PLANNED') return fail(response, 'A new offering starts as planned; add sections before opening it');
  const problem = await offeringProblem(parsed.data); if (problem) return fail(response, problem);
  if (await CourseOffering.findOne({ where: { courseId: parsed.data.courseId, semesterId: parsed.data.semesterId, programId: parsed.data.programId ?? null, curriculumVersionId: parsed.data.curriculumVersionId ?? null, admissionSessionId: parsed.data.admissionSessionId ?? null, offeringPurpose: parsed.data.offeringPurpose ?? 'REGULAR' } })) return conflict(response, 'This course is already offered in the academic scope for the same purpose');
  ok(response, 'Course offering created', await CourseOffering.create({ ...parsed.data, createdBy: actorId(request), updatedBy: actorId(request) }), {}, 201);
}
export async function updateOffering(request: Request, response: Response): Promise<void> {
  const row = await CourseOffering.findByPk(paramId(request)); if (!row) return notFound(response, 'Course offering not found');
  const parsed = offeringInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid course offering', parsed.success ? [] : parsed.error.issues);
  if (row.status === 'CANCELLED') return conflict(response, 'Cancelled offerings cannot be modified');
  if (row.status !== 'PLANNED' && (parsed.data.courseId || parsed.data.semesterId || parsed.data.offeringPurpose) && (parsed.data.courseId !== row.courseId || parsed.data.semesterId !== row.semesterId || (parsed.data.offeringPurpose ?? row.offeringPurpose) !== row.offeringPurpose)) return conflict(response, 'Course, semester and purpose can only change while an offering is planned');
  if (parsed.data.status && !(offeringTransitions[row.status] ?? []).includes(parsed.data.status)) return conflict(response, `Invalid offering status transition from ${row.status} to ${parsed.data.status}`);
  const sections = await CourseOfferingSection.count({ where: { offeringId: row.id, status: { [Op.ne]: 'CANCELLED' } } });
  if (parsed.data.status === 'OPEN' && sections === 0) return conflict(response, 'Add at least one section before opening the offering');
  if (parsed.data.maximumSections && parsed.data.maximumSections < sections) return conflict(response, `The offering already has ${sections} sections`);
  const merged = offeringInput.safeParse({ ...pickKnown(offeringInput, row.toJSON() as Record<string, unknown>), ...parsed.data }); if (!merged.success) return fail(response, 'Invalid course offering', merged.error.issues);
  const problem = await offeringProblem(merged.data, row); if (problem) return fail(response, problem);
  if ((parsed.data.courseId || parsed.data.semesterId || parsed.data.programId || parsed.data.curriculumVersionId || parsed.data.admissionSessionId || parsed.data.offeringPurpose) && await CourseOffering.findOne({ where: { courseId: merged.data.courseId, semesterId: merged.data.semesterId, programId: merged.data.programId ?? null, curriculumVersionId: merged.data.curriculumVersionId ?? null, admissionSessionId: merged.data.admissionSessionId ?? null, offeringPurpose: merged.data.offeringPurpose ?? 'REGULAR', id: { [Op.ne]: row.id } } })) return conflict(response, 'This course is already offered in the academic scope for the same purpose');
  await row.update({ ...parsed.data, updatedBy: actorId(request) }); ok(response, 'Course offering updated', row);
}
export async function deleteOffering(request: Request, response: Response): Promise<void> {
  const row = await CourseOffering.findByPk(paramId(request)); if (!row) return notFound(response, 'Course offering not found');
  if (row.status !== 'PLANNED') return conflict(response, 'Only planned offerings can be deleted; cancel an open offering instead');
  await sequelize.transaction(async (transaction) => { await CourseOfferingSection.destroy({ where: { offeringId: row.id }, transaction }); await row.destroy({ transaction }); });
  ok(response, 'Course offering removed', null);
}

export async function createSection(request: Request, response: Response): Promise<void> {
  const offering = await CourseOffering.findByPk(paramId(request)); if (!offering) return notFound(response, 'Course offering not found');
  const parsed = sectionInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid section', parsed.error.issues);
  if (['CLOSED', 'CANCELLED'].includes(offering.status)) return conflict(response, 'Sections cannot be added to a closed or cancelled offering');
  const active = await CourseOfferingSection.count({ where: { offeringId: offering.id, status: { [Op.ne]: 'CANCELLED' } } });
  if (offering.maximumSections && active >= offering.maximumSections) return conflict(response, `The offering is limited to ${offering.maximumSections} sections`);
  if (await CourseOfferingSection.findOne({ where: { offeringId: offering.id, sectionCode: parsed.data.sectionCode } })) return conflict(response, 'Section code already exists for this offering');
  ok(response, 'Section created', await CourseOfferingSection.create({ ...parsed.data, sectionName: parsed.data.sectionName ?? `Section ${parsed.data.sectionCode}`, offeringId: offering.id }), {}, 201);
}
export async function updateSection(request: Request, response: Response): Promise<void> {
  const row = await CourseOfferingSection.findByPk(paramId(request)); if (!row) return notFound(response, 'Section not found');
  const parsed = sectionInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid section', parsed.success ? [] : parsed.error.issues);
  if (parsed.data.sectionCode && await CourseOfferingSection.findOne({ where: { offeringId: row.offeringId, sectionCode: parsed.data.sectionCode, id: { [Op.ne]: row.id } } })) return conflict(response, 'Section code already exists for this offering');
  const registrations = await (await import('../models/studentRegistration.js')).StudentCourseRegistration.count({ where: { sectionId: row.id, status: { [Op.in]: ['REGISTERED', 'COMPLETED'] } } });
  if (parsed.data.capacity != null && parsed.data.capacity < registrations) return conflict(response, `Section capacity cannot be below current enrollment (${registrations})`);
  await row.update(parsed.data); ok(response, 'Section updated', row);
}
async function transitionSection(request: Request, response: Response, nextStatus: 'CLOSED' | 'CANCELLED'): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const row = await CourseOfferingSection.findByPk(paramId(request), { transaction, lock: Transaction.LOCK.UPDATE });
    if (!row) { await transaction.rollback(); return notFound(response, 'Section not found'); }
    const allowed: Record<string, string[]> = { OPEN: ['CLOSED', 'CANCELLED'], CLOSED: ['CANCELLED'], CANCELLED: [] };
    if (!(allowed[row.status] ?? []).includes(nextStatus)) { await transaction.rollback(); return conflict(response, `Invalid section status transition from ${row.status} to ${nextStatus}`); }
    await row.update({ status: nextStatus }, { transaction }); await transaction.commit(); ok(response, `Section ${nextStatus.toLowerCase()}`, row);
  } catch (error) { await transaction.rollback(); throw error; }
}
export async function closeSection(request: Request, response: Response): Promise<void> { return transitionSection(request, response, 'CLOSED'); }
export async function cancelSection(request: Request, response: Response): Promise<void> { return transitionSection(request, response, 'CANCELLED'); }
export async function deleteSection(request: Request, response: Response): Promise<void> {
  const row = await CourseOfferingSection.findByPk(paramId(request)); if (!row) return notFound(response, 'Section not found');
  const offering = await CourseOffering.findByPk(row.offeringId);
  if (offering && offering.status !== 'PLANNED') return conflict(response, 'Sections of an open offering are cancelled, not deleted');
  await row.destroy(); ok(response, 'Section removed', null);
}

/* -------------------------------------------------------------- demand derived from cohorts */
interface Demand { courseId: number; code: string; name: string; credits: number; cohorts: Array<{ cohortId: number; cohortCode: string; programCode: string; curriculumSemesterNumber: number; classification: string; isMandatory: boolean; electiveGroup: string | null }> }

/**
 * Works out which courses a regular term needs: for each planned or active cohort the term index counted
 * from its entry semester gives the curriculum semester the cohort is in, and that semester's courses are
 * the demand. Summer terms are demand-driven (repeat / remedial) and return no curriculum demand.
 */
async function deriveDemand(semester: Semester): Promise<Demand[]> {
  if (semester.termType !== 'REGULAR') return [];
  const regular = await Semester.findAll({ where: { termType: 'REGULAR' }, order: [['startDate', 'ASC'], ['id', 'ASC']] });
  const indexById = new Map(regular.map((item, index) => [item.id, index]));
  const targetIndex = indexById.get(semester.id); if (targetIndex === undefined) return [];
  const cohorts = await ProgrammeCohort.findAll({ where: { status: ['PLANNED', 'ACTIVE'], entrySemesterId: { [Op.ne]: null } }, include: [{ model: Program, as: 'program', attributes: ['id', 'code'] }] });
  const demand = new Map<number, Demand>();
  for (const cohort of cohorts) {
    const entryIndex = indexById.get(cohort.entrySemesterId as number); if (entryIndex === undefined || targetIndex < entryIndex) continue;
    const semesterNumber = cohort.entrySemesterNumber + (targetIndex - entryIndex);
    const planned = await CurriculumSemester.findOne({ where: { curriculumVersionId: cohort.curriculumVersionId, semesterNumber }, include: [{ model: CurriculumCourse, as: 'courses', include: [{ model: Course, as: 'course' }, { model: CurriculumElectiveGroup, as: 'electiveGroup', required: false }] }] });
    if (!planned) continue;
    for (const allocation of (planned.get('courses') as CurriculumCourse[] | undefined) ?? []) {
      const course = allocation.get('course') as Course; const group = allocation.get('electiveGroup') as CurriculumElectiveGroup | null;
      const entry = demand.get(course.id) ?? { courseId: course.id, code: course.code, name: course.name, credits: course.creditHours, cohorts: [] };
      entry.cohorts.push({ cohortId: cohort.id, cohortCode: cohort.code, programCode: (cohort.get('program') as Program).code, curriculumSemesterNumber: semesterNumber, classification: allocation.classification, isMandatory: allocation.isMandatory, electiveGroup: group?.code ?? null });
      demand.set(course.id, entry);
    }
  }
  return [...demand.values()].sort((a, b) => a.code.localeCompare(b.code));
}
export async function offeringSuggestions(request: Request, response: Response): Promise<void> {
  const semester = await Semester.findByPk(paramId(request)); if (!semester) return notFound(response, 'Semester not found');
  const demand = await deriveDemand(semester);
  const existing = new Set((await CourseOffering.findAll({ where: { semesterId: semester.id, offeringPurpose: 'REGULAR' }, attributes: ['courseId'] })).map((row) => row.courseId));
  ok(response, 'Offering suggestions derived from programme cohorts', demand.map((item) => ({ ...item, alreadyOffered: existing.has(item.courseId) })), { note: semester.termType === 'SUMMER' ? 'Summer terms are demand-driven (repeat, remedial, deficiency); add offerings manually.' : undefined });
}
export async function generateOfferings(request: Request, response: Response): Promise<void> {
  const semester = await Semester.findByPk(paramId(request)); if (!semester) return notFound(response, 'Semester not found');
  if (semester.termType !== 'REGULAR') return conflict(response, 'Offerings are generated for regular terms only; summer offerings are created on demand');
  if (['COMPLETED', 'ARCHIVED'].includes(semester.status)) return conflict(response, 'Courses cannot be offered in a completed or archived semester');
  const demand = await deriveDemand(semester); const created: number[] = []; const skipped: number[] = [];
  await sequelize.transaction(async (transaction) => {
    for (const item of demand) {
      const course = await Course.findOne({ where: { id: item.courseId, isActive: true, status: 'ACTIVE' }, transaction });
      if (!course || await CourseOffering.findOne({ where: { courseId: item.courseId, semesterId: semester.id, offeringPurpose: 'REGULAR' }, transaction })) { skipped.push(item.courseId); continue; }
      const row = await CourseOffering.create({ courseId: item.courseId, semesterId: semester.id, offeringPurpose: 'REGULAR', status: 'PLANNED', createdBy: actorId(request), updatedBy: actorId(request) }, { transaction }); created.push(row.id);
    }
  });
  ok(response, `${created.length} planned offerings created`, { created, skippedCourseIds: skipped });
}

export async function openOffering(request: Request, response: Response): Promise<void> {
  request.body = { ...(request.body as Record<string, unknown>), status: 'OPEN' };
  return updateOffering(request, response);
}

export async function closeOffering(request: Request, response: Response): Promise<void> {
  request.body = { ...(request.body as Record<string, unknown>), status: 'CLOSED' };
  return updateOffering(request, response);
}
