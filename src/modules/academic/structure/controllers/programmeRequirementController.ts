import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { AcademicPolicy, AcademicPolicyVersion, Course, Curriculum, CurriculumCourse, CurriculumElectiveGroup, CurriculumSemester, CurriculumVersion, GradingAssignment, GradingSystemVersion, ProgrammeGradingAssignment, Program } from '../../../../models/index.js';
import { ProgrammeRequirement, ProgrammeRequirementCourse } from '../models/academicStructure.js';
import { validateRequirementConfiguration, type RequirementDefinition } from '../services/programmeRequirements.js';
import { evaluateVersionCompliance } from '../../curriculum/services/courseOutline.js';
import { actorId, conflict, dateOnly, fail, idSchema, notFound, ok, optionalQueryId, paramId, pickKnown } from '../../../../lib/apiHelpers.js';

const category = z.enum(['TOTAL_CREDIT_HOURS', 'MANDATORY_COURSES', 'ELECTIVE_COURSES', 'ELECTIVE_CREDIT_HOURS', 'GENERAL_EDUCATION', 'CORE_COURSES', 'MAJOR_REQUIREMENTS', 'MINIMUM_CGPA', 'MINIMUM_GPA', 'COURSE_COMPLETION', 'PREREQUISITE_COMPLETION', 'OTHER']);
const configuration = z.object({ minimumCount: z.coerce.number().int().positive().nullable().optional(), minimumCredits: z.coerce.number().min(0).nullable().optional(), dependsOnCodes: z.array(z.string().trim().min(1).max(60)).max(30).optional(), electiveGroupIds: z.array(idSchema).max(50).optional() }).strict();
const requirementInput = z.object({
  curriculumVersionId: idSchema.nullable().optional(), code: z.string().trim().min(1).max(60), name: z.string().trim().min(2).max(180), description: z.string().trim().max(5000).nullable().optional(), category,
  requirementType: z.enum(['ALL', 'ANY', 'MINIMUM_COUNT', 'MINIMUM_CREDITS', 'MINIMUM_VALUE', 'BOOLEAN_COMPLETION']), requiredValue: z.coerce.number().min(0).max(100000).nullable().optional(), unit: z.string().trim().max(40).nullable().optional(),
  isMandatory: z.boolean().optional(), displayOrder: z.coerce.number().int().positive().max(1000).optional(), configuration: configuration.optional(), courseIds: z.array(idSchema).max(300).optional(),
  effectiveFrom: dateOnly.nullable().optional(), effectiveUntil: dateOnly.nullable().optional(), isActive: z.boolean().optional(),
}).strict();
const include = [{ model: ProgrammeRequirementCourse, as: 'courses', include: [{ model: Course, as: 'course', attributes: ['id', 'code', 'name', 'creditHours'] }], required: false }];

async function referenceProblem(programId: number, data: Partial<z.infer<typeof requirementInput>>): Promise<string | null> {
  if (data.effectiveFrom && data.effectiveUntil && data.effectiveUntil < data.effectiveFrom) return 'Effective end date must be on or after the effective start date';
  if (data.curriculumVersionId) {
    const version = await CurriculumVersion.findByPk(data.curriculumVersionId, { include: [{ model: Curriculum, as: 'curriculum' }] });
    if (!version || (version.get('curriculum') as Curriculum).programId !== programId) return 'Curriculum version does not belong to this programme';
  }
  if (data.courseIds?.length) { const found = await Course.count({ where: { id: data.courseIds } }); if (found !== new Set(data.courseIds).size) return 'One or more mapped courses do not exist'; }
  return null;
}
export async function listRequirements(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId'); if (!programId) return fail(response, 'Invalid programme id');
  const versionId = optionalQueryId(request.query.curriculumVersionId);
  ok(response, 'Programme requirements retrieved', await ProgrammeRequirement.findAll({ where: { programId, ...(versionId ? { [Op.or]: [{ curriculumVersionId: versionId }, { curriculumVersionId: null }] } : {}) }, include, order: [['displayOrder', 'ASC'], ['code', 'ASC']] }));
}
export async function createRequirement(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId'); if (!programId) return fail(response, 'Invalid programme id');
  const parsed = requirementInput.safeParse(request.body); if (!parsed.success) return fail(response, 'Invalid programme requirement', parsed.error.issues);
  if (!(await Program.findOne({ where: { id: programId, isActive: true } }))) return notFound(response, 'Programme not found or inactive');
  const problem = await referenceProblem(programId, parsed.data); if (problem) return fail(response, problem);
  const versionId = parsed.data.curriculumVersionId ?? null;
  if (await ProgrammeRequirement.findOne({ where: { programId, curriculumVersionId: versionId, code: parsed.data.code } })) return conflict(response, 'Requirement code already exists for this programme and curriculum scope');
  const { courseIds, ...fields } = parsed.data;
  const row = await sequelize.transaction(async (transaction) => {
    const created = await ProgrammeRequirement.create({ ...fields, programId, curriculumVersionId: versionId, configuration: fields.configuration ?? {}, status: 'DRAFT', createdBy: actorId(request), updatedBy: actorId(request) }, { transaction });
    for (const courseId of new Set(courseIds ?? [])) await ProgrammeRequirementCourse.create({ requirementId: created.id, courseId }, { transaction });
    return created;
  });
  ok(response, 'Programme requirement created', await ProgrammeRequirement.findByPk(row.id, { include }), {}, 201);
}
export async function updateRequirement(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeRequirement.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme requirement not found');
  const parsed = requirementInput.partial().safeParse(request.body); if (!parsed.success || !Object.keys(parsed.data).length) return fail(response, 'Invalid programme requirement', parsed.success ? [] : parsed.error.issues);
  if (row.status !== 'DRAFT' && Object.keys(parsed.data).some((key) => !['effectiveUntil', 'isActive', 'description'].includes(key))) return conflict(response, 'Published requirements only allow changes to the end date, description and active flag; archive it and create a new requirement instead');
  const problem = await referenceProblem(row.programId, { ...pickKnown(requirementInput, row.toJSON() as Record<string, unknown>), ...parsed.data } as Partial<z.infer<typeof requirementInput>>); if (problem) return fail(response, problem);
  if ((parsed.data.code || parsed.data.curriculumVersionId !== undefined) && await ProgrammeRequirement.findOne({ where: { programId: row.programId, curriculumVersionId: parsed.data.curriculumVersionId === undefined ? row.curriculumVersionId : parsed.data.curriculumVersionId, code: parsed.data.code ?? row.code, id: { [Op.ne]: row.id } } })) return conflict(response, 'Requirement code already exists for this programme and curriculum scope');
  const { courseIds, ...fields } = parsed.data;
  await sequelize.transaction(async (transaction) => {
    await row.update({ ...fields, updatedBy: actorId(request) }, { transaction });
    if (courseIds) { await ProgrammeRequirementCourse.destroy({ where: { requirementId: row.id }, transaction }); for (const courseId of new Set(courseIds)) await ProgrammeRequirementCourse.create({ requirementId: row.id, courseId }, { transaction }); }
  });
  ok(response, 'Programme requirement updated', await ProgrammeRequirement.findByPk(row.id, { include }));
}
export async function deleteRequirement(request: Request, response: Response): Promise<void> {
  const row = await ProgrammeRequirement.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme requirement not found');
  if (row.status !== 'DRAFT') return conflict(response, 'Only draft requirements can be deleted; archive a published requirement instead');
  await sequelize.transaction(async (transaction) => { await ProgrammeRequirementCourse.destroy({ where: { requirementId: row.id }, transaction }); await row.destroy({ transaction }); });
  ok(response, 'Programme requirement removed', null);
}

/** Loads every requirement that applies to a programme (and optional curriculum version) and validates the set as a whole. */
async function validateScope(programId: number, versionId: number | undefined) {
  const requirements = await ProgrammeRequirement.findAll({ where: { programId, isActive: true, status: { [Op.ne]: 'ARCHIVED' }, ...(versionId ? { [Op.or]: [{ curriculumVersionId: versionId }, { curriculumVersionId: null }] } : { curriculumVersionId: null }) }, include, order: [['displayOrder', 'ASC'], ['code', 'ASC']] });
  const definitions: RequirementDefinition[] = requirements.map((item) => {
    const config = item.configuration as z.infer<typeof configuration>;
    return { code: item.code, category: item.category, requiredValue: item.requiredValue, unit: item.unit, logic: item.requirementType, courseIds: ((item.get('courses') as ProgrammeRequirementCourse[] | undefined) ?? []).map((link) => link.courseId), electiveGroupIds: config.electiveGroupIds ?? [], minimumCount: config.minimumCount ?? (item.requirementType === 'MINIMUM_COUNT' ? item.requiredValue : null), minimumCredits: config.minimumCredits ?? (item.requirementType === 'MINIMUM_CREDITS' ? item.requiredValue : null), dependsOnCodes: config.dependsOnCodes ?? [], effectiveFrom: item.effectiveFrom ?? undefined, effectiveUntil: item.effectiveUntil };
  });
  const version = versionId ? await CurriculumVersion.findByPk(versionId, { include: [{ model: CurriculumSemester, as: 'semesters', include: [{ model: CurriculumElectiveGroup, as: 'electiveGroups' }, { model: CurriculumCourse, as: 'courses' }] }] }) : null;
  const semesters = (version?.get('semesters') as CurriculumSemester[] | undefined) ?? [];
  const curriculumCourseIds = new Set(semesters.flatMap((semester) => ((semester.get('courses') as CurriculumCourse[] | undefined) ?? []).map((course) => course.courseId)));
  const electiveGroupIds = new Set(semesters.flatMap((semester) => ((semester.get('electiveGroups') as CurriculumElectiveGroup[] | undefined) ?? []).map((group) => group.id)));
  const allCourseIds = new Set((await Course.findAll({ where: { id: [...new Set(definitions.flatMap((item) => item.courseIds ?? []))] }, attributes: ['id'] })).map((course) => course.id));
  const sessionValue = version?.get('effectiveAdmissionSessionId');
  const admissionSessionId = sessionValue == null ? null : Number(sessionValue);
  const assignmentScopes = admissionSessionId == null ? [{ admissionSessionId: null }] : [{ admissionSessionId }, { admissionSessionId: null }];
  const [gradingAssignments, programmeGradingAssignments] = await Promise.all([
    GradingAssignment.findAll({ where: { programId, [Op.or]: [{ curriculumVersionId: versionId ?? null }, { curriculumVersionId: null }] }, include: [{ model: GradingSystemVersion, as: 'gradingSystemVersion', where: { status: 'PUBLISHED' }, required: true }] }),
    ProgrammeGradingAssignment.findAll({ where: { programId, endedAt: null, [Op.or]: assignmentScopes }, include: [{ model: GradingSystemVersion, as: 'gradingSystemVersion', where: { status: ['PUBLISHED', 'SUPERSEDED'] }, required: true }] }),
  ]);
  const hasPublishedPolicy = (await AcademicPolicyVersion.count({ where: { status: 'PUBLISHED' }, include: [{ model: AcademicPolicy, as: 'policy', where: { category: 'GRADUATION', isActive: true } }] })) > 0;
  const compliance = versionId ? (await evaluateVersionCompliance(versionId))?.compliance : undefined;
  const result = validateRequirementConfiguration(definitions, { courseIds: allCourseIds, curriculumCourseIds, electiveGroupIds, hasPublishedGradingVersion: gradingAssignments.length > 0 || programmeGradingAssignments.length > 0, hasPublishedPolicy, curriculumStatus: version?.status, curriculumCredits: compliance?.totals.totalCredits, effectiveFrom: version?.effectiveFrom, effectiveUntil: version?.effectiveUntil });
  return { requirements, result };
}
export async function validateRequirements(request: Request, response: Response): Promise<void> {
  const programId = paramId(request, 'programId'); if (!programId) return fail(response, 'Invalid programme id');
  if (!(await Program.findByPk(programId))) return notFound(response, 'Programme not found');
  const { requirements, result } = await validateScope(programId, optionalQueryId(request.query.curriculumVersionId));
  ok(response, 'Programme requirements validated', { requirementCount: requirements.length, ...result });
}
async function setStatus(request: Request, response: Response, next: 'PUBLISHED' | 'ARCHIVED'): Promise<void> {
  const row = await ProgrammeRequirement.findByPk(paramId(request)); if (!row) return notFound(response, 'Programme requirement not found');
  const allowed = next === 'PUBLISHED' ? row.status === 'DRAFT' : row.status !== 'ARCHIVED';
  if (!allowed) return conflict(response, `A ${row.status.toLowerCase()} requirement cannot move to ${next.toLowerCase()}`);
  if (next === 'PUBLISHED') { const { result } = await validateScope(row.programId, row.curriculumVersionId ?? undefined); const own = result.errors.filter((issue) => !issue.field || issue.field.startsWith('requirements.')); if (own.length) return fail(response, 'The requirement set failed validation and cannot be published', own, 409); }
  await row.update({ status: next, updatedBy: actorId(request), ...(next === 'ARCHIVED' ? { isActive: false } : {}) }); ok(response, `Programme requirement ${next.toLowerCase()}`, row);
}
export const publishRequirement = (request: Request, response: Response): Promise<void> => setStatus(request, response, 'PUBLISHED');
export const archiveRequirement = (request: Request, response: Response): Promise<void> => setStatus(request, response, 'ARCHIVED');
