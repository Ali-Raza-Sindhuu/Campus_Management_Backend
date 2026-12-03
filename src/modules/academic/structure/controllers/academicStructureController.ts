import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import { AcademicUnit, AcademicYear, AdmissionSession, Course, Curriculum, CurriculumSemester, CurriculumVersion, Degree, DegreeType, Department, Program, Semester } from '../../../../models/index.js';
import { CourseOffering, ProgrammeCohort, ProgrammeCohortSection, ProgrammePathway, ProgrammeStructureRule } from '../models/academicStructure.js';
import { StudentAdmissionRecord } from '../../../admissions/index.js';
import { actorId, conflict, dateOnly, fail, idSchema, notFound, nullableUint, ok, optionalQueryId, optionalQueryString, paramId, pickKnown } from '../../../../lib/apiHelpers.js';
import { listMeta, parseListQuery } from '../../../../lib/listQuery.js';
import { isUsableCurriculumVersionStatus } from '../../curriculum/constants/curriculumLifecycle.js';

/* ------------------------------------------------------------------ structure rules */
const ruleInput = z.object({
  degreeTypeId: idSchema, code: z.string().trim().min(1).max(60), name: z.string().trim().min(2).max(180), description: z.string().trim().max(5000).nullable().optional(),
  effectiveFrom: dateOnly, effectiveUntil: dateOnly.nullable().optional(), status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(), enforcementMode: z.enum(['ADVISORY', 'STRICT']).optional(),
  entryQualification: z.string().trim().max(120).nullable().optional(), assessmentSystem: z.enum(['SEMESTER', 'ANNUAL', 'MODULAR']).optional(), isCreditBearing: z.boolean().optional(),
  minimumRegularSemesters: nullableUint(60), maximumRegularSemesters: nullableUint(60), maximumCompletionSemesters: nullableUint(60),
  minimumCreditHours: nullableUint(500), maximumCreditHours: nullableUint(500), generalEducationMinimumCredits: nullableUint(200), generalEducationCompletionSemester: nullableUint(30),
  majorMinimumCredits: nullableUint(300), majorMaximumCredits: nullableUint(300), interdisciplinaryMinimumCredits: nullableUint(200), courseworkMinimumCredits: nullableUint(300), thesisMinimumCredits: nullableUint(200),
  capstoneCredits: nullableUint(50), internshipCredits: nullableUint(50), regularLoadMinimum: nullableUint(60), regularLoadMaximum: nullableUint(60), regularLoadExceptionMaximum: nullableUint(60),
  summerLoadMaximum: nullableUint(60), summerRegularCoursesAllowed: z.boolean().optional(), minimumGraduationCgpa: z.coerce.number().min(0).max(4).nullable().optional(), sourceNote: z.string().trim().max(5000).nullable().optional(),
}).strict();
/** Once a rule is published only these fields may change; create a new effective-dated rule for anything else. */
const publishedEditable = new Set(['status', 'effectiveUntil', 'enforcementMode', 'description', 'sourceNote', 'name']);

function ruleConsistency(data: Record<string, unknown>): string | null {
  const pairs: Array<[string, string, string]> = [['minimumRegularSemesters', 'maximumRegularSemesters', 'regular semesters'], ['minimumCreditHours', 'maximumCreditHours', 'credit hours'], ['majorMinimumCredits', 'majorMaximumCredits', 'major credits'], ['regularLoadMinimum', 'regularLoadMaximum', 'regular course load']];
  for (const [low, high, label] of pairs) if (typeof data[low] === 'number' && typeof data[high] === 'number' && (data[low] as number) > (data[high] as number)) return `Minimum ${label} cannot exceed maximum ${label}`;
  const regularMax = data.regularLoadMaximum; const exception = data.regularLoadExceptionMaximum;
  if (typeof regularMax === 'number' && typeof exception === 'number' && exception < regularMax) return 'The exceptional course load maximum cannot be below the regular maximum';
  if (typeof data.effectiveFrom === 'string' && typeof data.effectiveUntil === 'string' && data.effectiveUntil < data.effectiveFrom) return 'Effective end date must be on or after the effective start date';
  return null;
}
async function overlappingPublished(degreeTypeId: number, from: string, until: string | null | undefined, excludeId?: number): Promise<ProgrammeStructureRule | null> {
  return ProgrammeStructureRule.findOne({ where: { degreeTypeId, status: 'PUBLISHED', ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}), effectiveFrom: { [Op.lte]: until ?? '9999-12-31' }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: from } }] } });
}
export async function listStructureRules(request: Request, response: Response): Promise<void> {
  const degreeTypeId = optionalQueryId(request.query.degreeTypeId); const status = optionalQueryString(request.query.status);
  ok(response, 'Programme structure rules retrieved', await ProgrammeStructureRule.findAll({ where: { ...(degreeTypeId ? { degreeTypeId } : {}), ...(status ? { status } : {}) }, include: [{ model: DegreeType, as: 'degreeType' }], order: [['degreeTypeId', 'ASC'], ['effectiveFrom', 'DESC']] }));
}
export async function getStructureRule(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeStructureRule.findByPk(paramId(request), { include: [{ model: DegreeType, as: 'degreeType' }] });
  if (!row) return notFound(response, 'Programme structure rule not found'); ok(response, 'Programme structure rule retrieved', row);
}
export async function createStructureRule(request: Request, response: Response): Promise<void> {
  const parsed = ruleInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid programme structure rule', parsed.error.issues);
  const problem = ruleConsistency(parsed.data); if (problem) return fail(response, problem);
  if (!(await DegreeType.findOne({ where: { id: parsed.data.degreeTypeId, isActive: true } }))) return fail(response, 'Degree type not found or inactive');
  if (await ProgrammeStructureRule.findOne({ where: { code: parsed.data.code } })) return conflict(response, 'Programme structure rule code already exists');
  if (await ProgrammeStructureRule.findOne({ where: { degreeTypeId: parsed.data.degreeTypeId, effectiveFrom: parsed.data.effectiveFrom } })) return conflict(response, 'A rule for this degree type already starts on that date');
  if (parsed.data.status === 'PUBLISHED' && await overlappingPublished(parsed.data.degreeTypeId, parsed.data.effectiveFrom, parsed.data.effectiveUntil)) return conflict(response, 'Another published rule for this degree type overlaps this effective period');
  const { minimumGraduationCgpa: _legacyMinimumCgpa, ...ruleData } = parsed.data;
  void _legacyMinimumCgpa;
  ok(response, 'Programme structure rule created', await ProgrammeStructureRule.create({ ...ruleData, minimumGraduationCgpa: null, createdBy: actorId(request), updatedBy: actorId(request) }), {}, 201);
}
export async function updateStructureRule(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeStructureRule.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme structure rule not found');
  const parsed = ruleInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid programme structure rule', parsed.success ? [] : parsed.error.issues);
  if (row.status === 'ARCHIVED') return conflict(response, 'Archived programme structure rules cannot be modified');
  if (row.status === 'PUBLISHED') { const locked = Object.keys(parsed.data).filter((key) => !publishedEditable.has(key)); if (locked.length) return conflict(response, `Published rules only allow changes to ${[...publishedEditable].join(', ')}. Create a new effective-dated rule to change ${locked.join(', ')}.`); }
  const merged = { ...row.toJSON(), ...parsed.data } as Record<string, unknown>; const problem = ruleConsistency(merged); if (problem) return fail(response, problem);
  if (parsed.data.degreeTypeId && !(await DegreeType.findOne({ where: { id: parsed.data.degreeTypeId, isActive: true } }))) return fail(response, 'Degree type not found or inactive');
  if (parsed.data.code && await ProgrammeStructureRule.findOne({ where: { code: parsed.data.code, id: { [Op.ne]: row.id } } })) return conflict(response, 'Programme structure rule code already exists');
  const start = (merged.effectiveFrom as string); const typeId = merged.degreeTypeId as number;
  if (parsed.data.effectiveFrom && await ProgrammeStructureRule.findOne({ where: { degreeTypeId: typeId, effectiveFrom: start, id: { [Op.ne]: row.id } } })) return conflict(response, 'A rule for this degree type already starts on that date');
  if (merged.status === 'PUBLISHED' && await overlappingPublished(typeId, start, merged.effectiveUntil as string | null | undefined, row.id)) return conflict(response, 'Another published rule for this degree type overlaps this effective period');
  const { minimumGraduationCgpa: _legacyMinimumCgpa, ...ruleData } = parsed.data;
  void _legacyMinimumCgpa;
  await row.update({ ...ruleData, updatedBy: actorId(request) }); ok(response, 'Programme structure rule updated', row);
}

/* ------------------------------------------------------------------ pathways */
const pathwayInput = z.object({
  fromProgramId: idSchema.nullable().optional(), fromQualification: z.string().trim().min(2).max(120).nullable().optional(), toProgramId: idSchema, pathwayType: z.enum(['ARTICULATION', 'EXIT_AWARD', 'LATERAL_ENTRY']),
  entrySemesterNumber: z.coerce.number().int().min(1).max(30).nullable().optional(), exitAfterSemesterNumber: z.coerce.number().int().min(1).max(30).nullable().optional(),
  minimumCreditHoursCompleted: nullableUint(500), minimumCgpa: z.coerce.number().min(0).max(4).nullable().optional(), maximumTransferCreditHours: nullableUint(500),
  effectiveFrom: dateOnly.nullable().optional(), effectiveUntil: dateOnly.nullable().optional(), isActive: z.boolean().optional(), notes: z.string().trim().max(5000).nullable().optional(),
}).strict();
async function pathwayProblem(data: z.infer<typeof pathwayInput>, excludeId?: number): Promise<string | null> {
  if (data.effectiveFrom && data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) return 'Effective end date must be on or after the effective start date';
  const target = await Program.findByPk(data.toProgramId); if (!target) return 'Target programme not found';
  const source = data.fromProgramId ? await Program.findByPk(data.fromProgramId) : null;
  if (data.fromProgramId && !source) return 'Source programme not found';
  if (data.fromProgramId === data.toProgramId) return 'A pathway cannot start and end at the same programme';
  if (data.pathwayType === 'LATERAL_ENTRY') { if (!data.fromProgramId && !data.fromQualification) return 'Lateral entry needs a source programme or an external qualification description'; } else if (!data.fromProgramId) return `${data.pathwayType === 'EXIT_AWARD' ? 'Exit awards' : 'Articulation pathways'} need a source programme`;
  if (data.pathwayType !== 'EXIT_AWARD' && !data.entrySemesterNumber) return 'Articulation and lateral entry pathways need the semester at which the learner enters the target programme';
  if (data.pathwayType === 'EXIT_AWARD' && !data.exitAfterSemesterNumber) return 'Exit awards need the semester after which the award is granted';
  if (data.entrySemesterNumber && target.totalSemesters && data.entrySemesterNumber > target.totalSemesters) return `Entry semester ${data.entrySemesterNumber} exceeds the ${target.totalSemesters} semesters of the target programme`;
  if (data.exitAfterSemesterNumber && source?.totalSemesters && data.exitAfterSemesterNumber > source.totalSemesters) return `Exit semester ${data.exitAfterSemesterNumber} exceeds the ${source.totalSemesters} semesters of the source programme`;
  const duplicate = await ProgrammePathway.findOne({ where: { fromProgramId: data.fromProgramId ?? null, fromQualification: data.fromProgramId ? null : data.fromQualification ?? null, toProgramId: data.toProgramId, pathwayType: data.pathwayType, ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}) } });
  return duplicate ? 'This pathway already exists' : null;
}
const pathwayInclude = [{ model: Program, as: 'fromProgram', required: false, attributes: ['id', 'code', 'name'] }, { model: Program, as: 'toProgram', attributes: ['id', 'code', 'name'] }];
export async function listPathways(request: Request, response: Response): Promise<void> {
  const programId = optionalQueryId(request.query.programId); const pathwayType = optionalQueryString(request.query.pathwayType);
  ok(response, 'Programme pathways retrieved', await ProgrammePathway.findAll({ where: { ...(pathwayType ? { pathwayType } : {}), ...(programId ? { [Op.or]: [{ fromProgramId: programId }, { toProgramId: programId }] } : {}) }, include: pathwayInclude, order: [['pathwayType', 'ASC'], ['id', 'ASC']] }));
}
export async function createPathway(request: Request, response: Response): Promise<void> {
  const parsed = pathwayInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid programme pathway', parsed.error.issues);
  const problem = await pathwayProblem(parsed.data); if (problem) return fail(response, problem, [], problem === 'This pathway already exists' ? 409 : 400);
  ok(response, 'Programme pathway created', await ProgrammePathway.create({ ...parsed.data, createdBy: actorId(request), updatedBy: actorId(request) }), {}, 201);
}
export async function updatePathway(request: Request, response: Response): Promise<void> {
  const row = await ProgrammePathway.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme pathway not found');
  const parsed = pathwayInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid programme pathway', parsed.success ? [] : parsed.error.issues);
  const merged = pathwayInput.safeParse({ ...pickKnown(pathwayInput, row.toJSON() as Record<string, unknown>), ...parsed.data }); if (!merged.success) return fail(response, 'Invalid programme pathway', merged.error.issues);
  const problem = await pathwayProblem(merged.data, row.id); if (problem) return fail(response, problem, [], problem === 'This pathway already exists' ? 409 : 400);
  await row.update({ ...parsed.data, updatedBy: actorId(request) }); ok(response, 'Programme pathway updated', row);
}
export async function deletePathway(request: Request, response: Response): Promise<void> {
  const row = await ProgrammePathway.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme pathway not found');
  await row.destroy(); ok(response, 'Programme pathway removed', null);
}

/* ------------------------------------------------------------------ cohorts */
const cohortInput = z.object({
  programId: idSchema, curriculumVersionId: idSchema, code: z.string().trim().min(1).max(50), name: z.string().trim().min(2).max(180), admissionSessionId: idSchema.nullable().optional(), entrySemesterId: idSchema.nullable().optional(),
  entrySemesterNumber: z.coerce.number().int().min(1).max(30).optional(), expectedCompletionSemesterId: idSchema.nullable().optional(), startDate: dateOnly.nullable().optional(), endDate: dateOnly.nullable().optional(),
  intakeCapacity: z.coerce.number().int().positive().max(100000).nullable().optional(), status: z.enum(['PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED']).optional(), notes: z.string().trim().max(5000).nullable().optional(),
}).strict();
const cohortTransitions: Record<string, string[]> = { PLANNED: ['PLANNED', 'ACTIVE', 'CANCELLED'], ACTIVE: ['ACTIVE', 'COMPLETED', 'CANCELLED'], COMPLETED: ['COMPLETED'], CANCELLED: ['CANCELLED'] };
const cohortStructural = ['programId', 'curriculumVersionId', 'entrySemesterId', 'entrySemesterNumber', 'startDate', 'endDate', 'admissionSessionId'];

async function cohortProblem(data: z.infer<typeof cohortInput>): Promise<string | null> {
  const program = await Program.findByPk(data.programId); if (!program || !program.isActive) return 'Programme not found or inactive';
  if (['SUSPENDED', 'PHASED_OUT', 'CLOSED'].includes(program.programmeStatus) && (data.status ?? 'PLANNED') !== 'CANCELLED') return `Programme is ${program.programmeStatus.toLowerCase().replace('_', ' ')} and cannot take a new cohort`;
  const version = await CurriculumVersion.findByPk(data.curriculumVersionId, { include: [{ model: Curriculum, as: 'curriculum' }] });
  if (!version || (version.get('curriculum') as Curriculum).programId !== data.programId) return 'Curriculum version does not belong to this programme';
  if (!isUsableCurriculumVersionStatus(version.status)) return 'Cohorts can only use an approved or published curriculum version';
  if (data.status === 'ACTIVE' && version.status !== 'PUBLISHED') return 'An active cohort needs a published curriculum version';
  if (!data.entrySemesterId && !data.startDate) return 'A cohort needs an entry semester or explicit start and end dates';
  if (data.startDate && data.endDate && data.endDate < data.startDate) return 'Cohort end date must be on or after the start date';
  const semesterCount = await CurriculumSemester.count({ where: { curriculumVersionId: version.id } });
  const entryNumber = data.entrySemesterNumber ?? 1;
  if (entryNumber > semesterCount) return `Entry semester ${entryNumber} exceeds the ${semesterCount} semesters defined in the curriculum version`;
  if (entryNumber > 1) {
    const pathway = await ProgrammePathway.findOne({ where: { toProgramId: data.programId, pathwayType: ['ARTICULATION', 'LATERAL_ENTRY'], entrySemesterNumber: entryNumber, isActive: true } });
    if (!pathway) return `Entry at semester ${entryNumber} needs an active articulation or lateral-entry pathway into this programme`;
  }
  let entrySemester: Semester | null = null;
  if (data.entrySemesterId) {
    entrySemester = await Semester.findByPk(data.entrySemesterId); if (!entrySemester) return 'Entry semester not found';
    const intake = program.intakeTerms;
    if (intake?.length && entrySemester.season && !intake.includes(entrySemester.season)) return `${program.code} accepts intakes in ${intake.join(', ')} only; the entry semester is ${entrySemester.season}`;
  }
  if (data.expectedCompletionSemesterId) {
    const completion = await Semester.findByPk(data.expectedCompletionSemesterId); if (!completion) return 'Expected completion semester not found';
    if (entrySemester && completion.startDate < entrySemester.startDate) return 'Expected completion semester cannot start before the entry semester';
  }
  if (data.admissionSessionId) {
    const session = await AdmissionSession.findByPk(data.admissionSessionId); if (!session) return 'Admission session not found';
    if (session.intakeSemesterId && data.entrySemesterId && session.intakeSemesterId !== data.entrySemesterId) return 'Cohort entry semester differs from the intake semester of the admission session';
  }
  return null;
}
const cohortInclude = [{ model: Program, as: 'program', attributes: ['id', 'code', 'name'] }, { model: CurriculumVersion, as: 'curriculumVersion', attributes: ['id', 'versionNumber', 'name', 'status'] }, { model: Semester, as: 'entrySemester', required: false }, { model: AdmissionSession, as: 'admissionSession', required: false, attributes: ['id', 'name', 'sessionType'] }];
export async function listCohorts(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'status', 'startDate', 'endDate', 'createdAt'],
    defaultSort: [['code', 'ASC']],
    filters: z.object({
      programId: idSchema.optional(),
      entrySemesterId: idSchema.optional(),
      admissionSessionId: idSchema.optional(),
      curriculumVersionId: idSchema.optional(),
      status: z.enum(['PLANNED', 'ACTIVE', 'COMPLETED', 'CANCELLED']).optional(),
    }).strict(),
  });
  const result = await ProgrammeCohort.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { notes: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: cohortInclude,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  ok(response, 'Programme cohorts retrieved', result.rows, { meta: listMeta(query, result.count) });
}
export async function getCohort(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeCohort.findByPk(paramId(request), { include: cohortInclude }); if (!row) return notFound(response, 'Programme cohort not found'); ok(response, 'Programme cohort retrieved', row);
}
export async function createCohort(request: Request, response: Response): Promise<void> {
  const parsed = cohortInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid programme cohort', parsed.error.issues);
  if (parsed.data.status && !['PLANNED', 'ACTIVE'].includes(parsed.data.status)) return fail(response, 'A new cohort starts as planned or active');
  if (await ProgrammeCohort.findOne({ where: { code: parsed.data.code } })) return conflict(response, 'Cohort code already exists');
  const problem = await cohortProblem(parsed.data); if (problem) return fail(response, problem);
  ok(response, 'Programme cohort created', await ProgrammeCohort.create({ ...parsed.data, createdBy: actorId(request), updatedBy: actorId(request) }), {}, 201);
}
export async function updateCohort(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeCohort.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme cohort not found');
  const parsed = cohortInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid programme cohort', parsed.success ? [] : parsed.error.issues);
  if (parsed.data.status && !(cohortTransitions[row.status] ?? []).includes(parsed.data.status)) return conflict(response, `Invalid cohort status transition from ${row.status} to ${parsed.data.status}`);
  if (['ACTIVE', 'COMPLETED'].includes(row.status) && Object.keys(parsed.data).some((key) => cohortStructural.includes(key) && (parsed.data as Record<string, unknown>)[key] !== (row.toJSON() as Record<string, unknown>)[key])) return conflict(response, 'Programme, curriculum version and entry term cannot change after a cohort has started');
  if (parsed.data.code && await ProgrammeCohort.findOne({ where: { code: parsed.data.code, id: { [Op.ne]: row.id } } })) return conflict(response, 'Cohort code already exists');
  const merged = cohortInput.safeParse({ ...pickKnown(cohortInput, row.toJSON() as Record<string, unknown>), ...parsed.data }); if (!merged.success) return fail(response, 'Invalid programme cohort', merged.error.issues);
  if (row.status === 'PLANNED' || parsed.data.status === 'ACTIVE' || Object.keys(parsed.data).some((key) => cohortStructural.includes(key))) { const problem = await cohortProblem(merged.data); if (problem) return fail(response, problem); }
  await row.update({ ...parsed.data, updatedBy: actorId(request) }); ok(response, 'Programme cohort updated', row);
}

/* ------------------------------------------------------------------ cohort sections used by admission handover and academic operations */
const cohortSectionInput = z.object({ sectionCode: z.string().trim().min(1).max(20), sectionName: z.string().trim().min(2).max(120), capacity: z.coerce.number().int().positive().max(100000), status: z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional() }).strict();
const sectionRows = async (cohortId: number, request: Request) => {
  const query = parseListQuery(request, {
    sortFields: ['sectionCode', 'sectionName', 'capacity', 'status'],
    defaultSort: [['sectionCode', 'ASC']],
    filters: z.object({ status: z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional() }).strict(),
  });
  const result = await ProgrammeCohortSection.findAndCountAll({
    where: {
      cohortId,
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ sectionCode: { [Op.like]: `%${query.q}%` } }, { sectionName: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  const rows = result.rows;
  const counts = rows.length ? await StudentAdmissionRecord.findAll({ attributes: ['sectionId'], where: { cohortId, sectionId: { [Op.in]: rows.map((row) => row.id) }, status: { [Op.ne]: 'WITHDRAWN' } } }) : [];
  const countMap = new Map<number, number>();
  for (const row of counts) { const id = Number(row.get('sectionId')); if (id) countMap.set(id, (countMap.get(id) ?? 0) + 1); }
  return { rows: rows.map((row) => ({ ...row.toJSON(), currentEnrollment: countMap.get(row.id) ?? 0 })), meta: listMeta(query, result.count) };
};
export async function listCohortSections(request: Request, response: Response): Promise<void> {
  const cohortId = Number(request.params.cohortId); if (!Number.isSafeInteger(cohortId) || cohortId <= 0) return fail(response, 'Invalid cohort id'); if (!(await ProgrammeCohort.findByPk(cohortId))) return notFound(response, 'Programme cohort not found');
  const result = await sectionRows(cohortId, request);
  ok(response, 'Cohort sections retrieved', result.rows, { meta: result.meta });
}
export async function getCohortSection(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeCohortSection.findByPk(paramId(request)); if (!row) return notFound(response, 'Cohort section not found');
  const currentEnrollment = await StudentAdmissionRecord.count({ where: { sectionId: row.id, status: { [Op.ne]: 'WITHDRAWN' } } });
  ok(response, 'Cohort section retrieved', { ...(row.toJSON() as Record<string, unknown>), currentEnrollment });
}
export async function createCohortSection(request: Request, response: Response): Promise<void> {
  const cohortId = Number(request.params.cohortId); const cohort = await ProgrammeCohort.findByPk(cohortId); if (!cohort) return notFound(response, 'Programme cohort not found');
  const parsed = cohortSectionInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid cohort section', parsed.error.issues);
  if (parsed.data.status === 'CANCELLED') return fail(response, 'A new cohort section cannot start cancelled');
  if (await ProgrammeCohortSection.findOne({ where: { cohortId, sectionCode: parsed.data.sectionCode } })) return conflict(response, 'Section code already exists in this cohort');
  if (cohort.intakeCapacity != null && parsed.data.capacity > cohort.intakeCapacity) return conflict(response, 'Section capacity cannot exceed cohort intake capacity');
  const row = await ProgrammeCohortSection.create({ ...parsed.data, cohortId });
  ok(response, 'Cohort section created', { ...(row.toJSON() as Record<string, unknown>), currentEnrollment: 0 }, {}, 201);
}
export async function updateCohortSection(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeCohortSection.findByPk(paramId(request)); if (!row) return notFound(response, 'Cohort section not found');
  const parsed = cohortSectionInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid cohort section', parsed.success ? [] : parsed.error.issues);
  if (parsed.data.sectionCode && await ProgrammeCohortSection.findOne({ where: { cohortId: row.cohortId, sectionCode: parsed.data.sectionCode, id: { [Op.ne]: row.id } } })) return conflict(response, 'Section code already exists in this cohort');
  const current = await StudentAdmissionRecord.count({ where: { sectionId: row.id, status: { [Op.ne]: 'WITHDRAWN' } } });
  if (parsed.data.capacity != null && parsed.data.capacity < current) return conflict(response, `Section capacity cannot be below current enrollment (${current})`);
  await row.update(parsed.data); ok(response, 'Cohort section updated', row);
}
export async function deleteCohortSection(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeCohortSection.findByPk(paramId(request)); if (!row) return notFound(response, 'Cohort section not found');
  const current = await StudentAdmissionRecord.count({ where: { sectionId: row.id } }); if (current) return conflict(response, 'A section with enrolled or historical students cannot be deleted; cancel it instead');
  await row.destroy(); ok(response, 'Cohort section removed', null);
}

/* ------------------------------------------------------------------ overview */
export async function academicStructureOverview(_request: Request, response: Response): Promise<void> {
  const [units, departments, programs, degreeTypes, years, sessions, versions] = await Promise.all([
    AcademicUnit.findAll({ order: [['name', 'ASC']] }),
    Department.findAll({ order: [['name', 'ASC']] }),
    Program.findAll({ include: [{ model: Degree, as: 'degree', include: [{ model: DegreeType, as: 'degreeType', required: false }] }], order: [['name', 'ASC']] }),
    DegreeType.findAll({ include: [{ model: ProgrammeStructureRule, as: 'structureRules', required: false, where: { status: 'PUBLISHED' } }], order: [['name', 'ASC']] }),
    AcademicYear.findAll({ include: [{ model: Semester, as: 'semesters' }], order: [['startDate', 'DESC']] }),
    AdmissionSession.findAll(),
    CurriculumVersion.findAll({ include: [{ model: Curriculum, as: 'curriculum', attributes: ['programId'] }] }),
  ]);
  const [courseCount, offeringCount, cohortCount, pathwayCount, ruleCount] = await Promise.all([Course.count(), CourseOffering.count(), ProgrammeCohort.count(), ProgrammePathway.count(), ProgrammeStructureRule.count()]);
  const publishedByProgram = new Map<number, CurriculumVersion>();
  for (const version of versions.filter((item) => item.status === 'PUBLISHED')) { const programId = (version.get('curriculum') as Curriculum).programId; const existing = publishedByProgram.get(programId); if (!existing || version.effectiveFrom > existing.effectiveFrom) publishedByProgram.set(programId, version); }
  const programNode = (program: Program) => { const degree = program.get('degree') as Degree | null; const type = degree?.get('degreeType') as DegreeType | null | undefined; const published = publishedByProgram.get(program.id); return { id: program.id, code: program.code, name: program.name, degree: degree ? { id: degree.id, abbreviation: degree.abbreviation, name: degree.name } : null, degreeType: type ? { id: type.id, code: type.code, awardLevel: type.awardLevel } : null, programmeStatus: program.programmeStatus, totalSemesters: program.totalSemesters, creditHours: program.creditHours, isCreditBearing: program.isCreditBearing, publishedCurriculumVersionId: published?.id ?? null, publishedCurriculumVersionNumber: published?.versionNumber ?? null }; };
  const departmentNode = (department: Department) => ({ id: department.id, code: department.code, name: department.name, isActive: department.isActive, programmes: programs.filter((program) => program.departmentId === department.id).map(programNode) });
  const unitNode = (unit: AcademicUnit): Record<string, unknown> => ({ id: unit.id, code: unit.code, name: unit.name, unitType: unit.unitType, departments: departments.filter((department) => department.academicUnitId === unit.id).map(departmentNode), children: units.filter((child) => child.parentId === unit.id).map(unitNode) });
  const attention: Array<{ code: string; message: string; count: number; ids: number[] }> = [];
  const flag = (code: string, message: string, ids: number[]): void => { if (ids.length) attention.push({ code, message, count: ids.length, ids }); };
  flag('DEPARTMENT_WITHOUT_UNIT', 'Departments that are not placed under a faculty or school', departments.filter((d) => d.isActive && d.academicUnitId == null).map((d) => d.id));
  flag('DEGREE_WITHOUT_TYPE', 'Degrees without a degree type, so no HEC structure rule can apply', [...new Set(programs.filter((p) => p.isActive && !(p.get('degree') as Degree | null)?.degreeTypeId).map((p) => p.degreeId).filter((id): id is number => id !== null))]);
  flag('PROGRAMME_WITHOUT_PUBLISHED_CURRICULUM', 'Active programmes without a published curriculum version', programs.filter((p) => p.isActive && p.programmeStatus === 'ACTIVE' && !publishedByProgram.has(p.id)).map((p) => p.id));
  flag('PROGRAMME_WITHOUT_SEMESTER_COUNT', 'Credit-bearing programmes that do not declare total semesters', programs.filter((p) => p.isActive && p.isCreditBearing && p.totalSemesters == null).map((p) => p.id));
  flag('ADMISSION_SESSION_WITHOUT_ACADEMIC_YEAR', 'Admission sessions not linked to a structured academic year', sessions.filter((s) => s.academicYearId == null).map((s) => s.id));
  flag('ADMISSION_SESSION_WITHOUT_INTAKE_SEMESTER', 'Admission sessions without an intake semester', sessions.filter((s) => s.intakeSemesterId == null).map((s) => s.id));
  flag('DEGREE_TYPE_WITHOUT_RULE', 'Credit-bearing degree types without a published structure rule', degreeTypes.filter((t) => t.isActive && t.isDegreeGranting && !((t.get('structureRules') as ProgrammeStructureRule[] | undefined)?.length)).map((t) => t.id));
  ok(response, 'Academic structure overview retrieved', {
    counts: { academicUnits: units.length, departments: departments.length, degreeTypes: degreeTypes.length, degrees: new Set(programs.map((p) => p.degreeId).filter((id): id is number => id !== null)).size, programmes: programs.length, courses: courseCount, curricula: new Set(versions.map((v) => (v.get('curriculum') as Curriculum).programId)).size, publishedCurriculumVersions: versions.filter((v) => v.status === 'PUBLISHED').length, structureRules: ruleCount, courseOfferings: offeringCount, cohorts: cohortCount, pathways: pathwayCount, academicYears: years.length, semesters: years.reduce((total, year) => total + ((year.get('semesters') as Semester[] | undefined)?.length ?? 0), 0), admissionSessions: sessions.length },
    academicUnits: units.filter((unit) => unit.parentId == null).map(unitNode),
    unassignedDepartments: departments.filter((department) => department.academicUnitId == null).map(departmentNode),
    degreeTypes: degreeTypes.map((type) => ({ id: type.id, code: type.code, name: type.name, awardLevel: type.awardLevel, isDegreeGranting: type.isDegreeGranting, publishedRuleCodes: ((type.get('structureRules') as ProgrammeStructureRule[] | undefined) ?? []).map((rule) => rule.code) })),
    terms: years.map((year) => ({ id: year.id, code: year.code, name: year.name, status: year.status, semesters: ((year.get('semesters') as Semester[] | undefined) ?? []).sort((a, b) => a.sequenceNumber - b.sequenceNumber).map((semester) => ({ id: semester.id, code: semester.code, name: semester.name, season: semester.season, termType: semester.termType, status: semester.status })) })),
    attention,
  });
}
