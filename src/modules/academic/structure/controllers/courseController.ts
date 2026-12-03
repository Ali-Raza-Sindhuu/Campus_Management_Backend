import type { Request, Response } from 'express';
import { z } from 'zod';
import { Op } from 'sequelize';
import { Course, CourseCategory, CourseCorequisite, CourseEquivalency, CoursePrerequisite, CurriculumCourse, CurriculumSemester, CurriculumVersion, Department } from '../../../../models/index.js';
import { updateWithVersion } from '../../../../lib/concurrency.js';
import { listBooleanFilter, listMeta, parseListQuery } from '../../../../lib/listQuery.js';

const idSchema = z.coerce.number().int().positive();
const categorySchema = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(120), description: z.string().trim().max(5000).nullable().optional(), isActive: z.boolean().optional() }).strict();
const categoryUpdateSchema = categorySchema.partial().extend({ version: z.coerce.number().int().nonnegative() }).strict();
const courseSchema = z.object({
  categoryId: idSchema.nullable().optional(), departmentId: idSchema.nullable().optional(), code: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(180), description: z.string().trim().max(5000).nullable().optional(),
  creditHours: z.coerce.number().int().min(0).max(30), theoryCreditHours: z.coerce.number().int().min(0).max(30).optional(), practicalCreditHours: z.coerce.number().int().min(0).max(30).optional(), contactHoursPerWeek: z.coerce.number().int().min(0).max(60).nullable().optional(),
  courseType: z.enum(['THEORY', 'LAB', 'THEORY_LAB', 'PROJECT', 'CAPSTONE', 'INTERNSHIP', 'THESIS', 'SEMINAR', 'WORKSHOP', 'FIELD_WORK']).optional(), courseNumberLevel: z.coerce.number().int().min(100).max(900).nullable().optional(),
  gradingMode: z.enum(['LETTER', 'PASS_FAIL', 'AUDIT', 'NON_GRADED']).optional(), isCreditBearing: z.boolean().optional(), isSummerEligible: z.boolean().optional(),
  level: z.string().trim().max(40).nullable().optional(), status: z.enum(['ACTIVE', 'INACTIVE']).optional(), isActive: z.boolean().optional(),
}).strict();
const courseUpdateSchema = courseSchema.partial().extend({ version: z.coerce.number().int().nonnegative() }).strict();
interface CreditShape { creditHours: number; theoryCreditHours: number; practicalCreditHours: number; isCreditBearing: boolean; courseType: string }
/** HEC notation: credit hours = theory + practical, e.g. 3 (2+1). Lab-only courses are (0+n); theory-only courses (n+0). */
function creditProblem(shape: CreditShape): string | null {
  if (shape.theoryCreditHours + shape.practicalCreditHours !== shape.creditHours) return `Credit hours (${shape.creditHours}) must equal theory (${shape.theoryCreditHours}) plus practical (${shape.practicalCreditHours}) credit hours`;
  if (!shape.isCreditBearing) return shape.creditHours === 0 ? null : 'A non-credit course must have zero credit hours';
  if (shape.creditHours === 0) return 'A credit-bearing course needs at least one credit hour';
  if (shape.courseType === 'THEORY' && shape.practicalCreditHours > 0) return 'A theory course cannot carry practical credit hours; use THEORY_LAB';
  if (shape.courseType === 'LAB' && (shape.practicalCreditHours === 0 || shape.theoryCreditHours > 0)) return 'A lab course must be entirely practical, for example 1 (0+1)';
  if (shape.courseType === 'THEORY_LAB' && (shape.practicalCreditHours === 0 || shape.theoryCreditHours === 0)) return 'A theory and lab course needs both theory and practical credit hours, for example 3 (2+1)';
  return null;
}
const prerequisiteSchema = z.object({ prerequisiteCourseId: idSchema, minimumGrade: z.string().trim().max(20).nullable().optional(), isMandatory: z.boolean().optional() }).strict();
const corequisiteSchema = z.object({ corequisiteCourseId: idSchema, isMandatory: z.boolean().optional(), description: z.string().trim().max(5000).nullable().optional() }).strict();
const equivalencySchema = z.object({ equivalentCourseId: idSchema, equivalencyType: z.enum(['EXACT', 'REPLACEMENT']).optional(), description: z.string().trim().max(5000).nullable().optional() }).strict();
const actor = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const invalid = (response: Response, message: string, errors: unknown = []): void => { response.status(400).json({ success: false, message, errors }); };
const missing = (response: Response, message: string): void => { response.status(404).json({ success: false, message, errors: [] }); };
const conflict = (response: Response, message: string): void => { response.status(409).json({ success: false, message, errors: [] }); };
const requestId = (request: Request): number | undefined => { const parsed = idSchema.safeParse(request.params.id); return parsed.success ? parsed.data : undefined; };
const categoryInclude = { model: CourseCategory, as: 'category', required: false };
const departmentInclude = { model: Department, as: 'department', required: false };

export async function adminCourseCategories(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({ isActive: listBooleanFilter.optional() }).strict(),
  });
  const result = await CourseCategory.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { description: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  response.json({ success: true, message: 'Course categories retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function createCourseCategory(request: Request, response: Response): Promise<void> { const parsed = categorySchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid course category details', parsed.error.issues); if (await CourseCategory.findOne({ where: { code: parsed.data.code } })) return conflict(response, 'Course category code already exists'); const row = await CourseCategory.create({ ...parsed.data, createdBy: actor(request), updatedBy: actor(request) }); response.status(201).json({ success: true, message: 'Course category created', data: row }); }
export async function updateCourseCategory(request: Request, response: Response): Promise<void> {
  const row = await CourseCategory.findByPk(requestId(request));
  if (!row) return missing(response, 'Course category not found');
  const parsed = categoryUpdateSchema.safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 1) return invalid(response, 'Course category updates require a version and at least one changed field', parsed.success ? [] : parsed.error.issues);
  const { version, ...changes } = parsed.data;
  if (changes.code && await CourseCategory.findOne({ where: { code: changes.code } }).then((item) => item && item.id !== row.id)) return conflict(response, 'Course category code already exists');
  await updateWithVersion(row, version, { ...changes, updatedBy: actor(request) });
  response.json({ success: true, message: 'Course category updated', data: row });
}

export async function adminCourses(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'creditHours', 'courseType', 'status', 'createdAt'],
    defaultSort: [['code', 'ASC']],
    filters: z.object({
      departmentId: idSchema.optional(),
      categoryId: idSchema.optional(),
      status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
      isActive: listBooleanFilter.optional(),
    }).strict(),
  });
  const result = await Course.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [categoryInclude, departmentInclude],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Courses retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function getCourse(request: Request, response: Response): Promise<void> { const course = await Course.findByPk(requestId(request), { include: [categoryInclude, departmentInclude, { model: CoursePrerequisite, as: 'prerequisites', include: [{ model: Course, as: 'prerequisiteCourse' }] }, { model: CourseCorequisite, as: 'corequisites', include: [{ model: Course, as: 'corequisiteCourse' }] }, { model: CourseEquivalency, as: 'equivalencies', include: [{ model: Course, as: 'equivalentCourse' }] }] }); if (!course) return missing(response, 'Course not found'); response.json({ success: true, message: 'Course retrieved', data: course }); }
async function validateReferences(categoryId: number | null | undefined, departmentId: number | null | undefined): Promise<string | null> { if (categoryId != null && !(await CourseCategory.findOne({ where: { id: categoryId, isActive: true } }))) return 'Course category not found or inactive'; if (departmentId != null && !(await Department.findOne({ where: { id: departmentId, isActive: true } }))) return 'Department not found or inactive'; return null; }
export async function createCourse(request: Request, response: Response): Promise<void> { const parsed = courseSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid course details', parsed.error.issues); if (await Course.findOne({ where: { code: parsed.data.code } })) return conflict(response, 'Course code already exists'); const referenceError = await validateReferences(parsed.data.categoryId, parsed.data.departmentId); if (referenceError) return invalid(response, referenceError); const isCreditBearing = parsed.data.isCreditBearing ?? true; const shape: CreditShape = { creditHours: parsed.data.creditHours, theoryCreditHours: parsed.data.theoryCreditHours ?? (parsed.data.practicalCreditHours === undefined ? parsed.data.creditHours : parsed.data.creditHours - parsed.data.practicalCreditHours), practicalCreditHours: parsed.data.practicalCreditHours ?? 0, isCreditBearing, courseType: parsed.data.courseType ?? 'THEORY' }; const creditError = creditProblem(shape); if (creditError) return invalid(response, creditError); const row = await Course.create({ ...parsed.data, theoryCreditHours: shape.theoryCreditHours, practicalCreditHours: shape.practicalCreditHours, isCreditBearing, createdBy: actor(request), updatedBy: actor(request) }); response.status(201).json({ success: true, message: 'Course created', data: row }); }
export async function updateCourse(request: Request, response: Response): Promise<void> {
  const row = await Course.findByPk(requestId(request));
  if (!row) return missing(response, 'Course not found');
  const parsed = courseUpdateSchema.safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 1) return invalid(response, 'Course updates require a version and at least one changed field', parsed.success ? [] : parsed.error.issues);
  const { version, ...changes } = parsed.data;
  if (changes.code && await Course.findOne({ where: { code: changes.code } }).then((item) => item && item.id !== row.id)) return conflict(response, 'Course code already exists');
  const referenceError = await validateReferences(changes.categoryId === undefined ? row.categoryId : changes.categoryId, changes.departmentId === undefined ? row.departmentId : changes.departmentId);
  if (referenceError) return invalid(response, referenceError);
  const creditChange = ['creditHours', 'theoryCreditHours', 'practicalCreditHours', 'isCreditBearing', 'courseType'].some((key) => key in changes);
  const patch: Record<string, unknown> = { ...changes };
  if (creditChange) {
    const creditHours = changes.creditHours ?? row.creditHours;
    const practicalCreditHours = changes.practicalCreditHours ?? row.practicalCreditHours;
    let theoryCreditHours = changes.theoryCreditHours ?? row.theoryCreditHours;
    if (changes.creditHours !== undefined && changes.theoryCreditHours === undefined) theoryCreditHours = changes.practicalCreditHours === undefined ? (row.practicalCreditHours === 0 ? creditHours : -1) : creditHours - practicalCreditHours;
    if (theoryCreditHours < 0) return invalid(response, 'Provide the theory and practical credit hour split when changing the credit hours of a course that has practical hours');
    const shape: CreditShape = { creditHours, theoryCreditHours, practicalCreditHours, isCreditBearing: changes.isCreditBearing ?? row.isCreditBearing, courseType: changes.courseType ?? row.courseType };
    const creditError = creditProblem(shape);
    if (creditError) return invalid(response, creditError);
    patch.theoryCreditHours = theoryCreditHours;
    patch.practicalCreditHours = practicalCreditHours;
    if ((creditHours !== row.creditHours || shape.isCreditBearing !== row.isCreditBearing) && await CurriculumCourse.count({ where: { courseId: row.id }, include: [{ model: CurriculumSemester, as: 'curriculumSemester', required: true, include: [{ model: CurriculumVersion, as: 'curriculumVersion', required: true, where: { status: ['PENDING_REVIEW', 'APPROVED', 'PUBLISHED'] } }] }] })) return conflict(response, 'This course is part of a reviewed or published curriculum version, so its credit hours cannot change. Create a new curriculum version with a replacement course instead.');
  }
  await updateWithVersion(row, version, { ...patch, updatedBy: actor(request) });
  response.json({ success: true, message: 'Course updated', data: row });
}

async function ensureCoursePair(courseId: number | undefined, otherId: number, response: Response): Promise<Course | null> { if (!courseId) { invalid(response, 'Invalid course id'); return null; } if (courseId === otherId) { invalid(response, 'A course cannot reference itself'); return null; } const other = await Course.findOne({ where: { id: otherId, isActive: true, status: 'ACTIVE' } }); if (!other) { invalid(response, 'Referenced course not found or inactive'); return null; } return other; }
async function wouldCreatePrerequisiteCycle(courseId: number, prerequisiteCourseId: number): Promise<boolean> {
  const edges = await CoursePrerequisite.findAll({ attributes: ['courseId', 'prerequisiteCourseId'] });
  const next = new Map<number, number[]>();
  for (const edge of edges) next.set(edge.courseId, [...(next.get(edge.courseId) ?? []), edge.prerequisiteCourseId]);
  next.set(courseId, [...(next.get(courseId) ?? []), prerequisiteCourseId]);
  const visited = new Set<number>(); const stack = [prerequisiteCourseId];
  while (stack.length) { const current = stack.pop()!; if (current === courseId) return true; if (visited.has(current)) continue; visited.add(current); stack.push(...(next.get(current) ?? [])); }
  return false;
}
export async function createPrerequisite(request: Request, response: Response): Promise<void> { const courseId = requestId(request); const parsed = prerequisiteSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid prerequisite details', parsed.error.issues); if (!courseId || !(await Course.findOne({ where: { id: courseId, isActive: true, status: 'ACTIVE' } }))) return missing(response, 'Course not found or inactive'); if (!(await ensureCoursePair(courseId, parsed.data.prerequisiteCourseId, response))) return; if (await CoursePrerequisite.findOne({ where: { courseId, prerequisiteCourseId: parsed.data.prerequisiteCourseId } })) return conflict(response, 'Prerequisite already exists'); if (await wouldCreatePrerequisiteCycle(courseId, parsed.data.prerequisiteCourseId)) return conflict(response, 'This prerequisite would create a circular dependency'); const row = await CoursePrerequisite.create({ ...parsed.data, courseId }); response.status(201).json({ success: true, message: 'Course prerequisite created', data: row }); }
export async function deletePrerequisite(request: Request, response: Response): Promise<void> { const row = await CoursePrerequisite.findByPk(requestId(request)); if (!row) return missing(response, 'Course prerequisite not found'); await row.destroy(); response.json({ success: true, message: 'Course prerequisite removed', data: null }); }
export async function createCorequisite(request: Request, response: Response): Promise<void> { const courseId = requestId(request); const parsed = corequisiteSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid course co-requisite details', parsed.error.issues); if (!courseId || !(await Course.findOne({ where: { id: courseId, isActive: true, status: 'ACTIVE' } }))) return missing(response, 'Course not found or inactive'); if (!(await ensureCoursePair(courseId, parsed.data.corequisiteCourseId, response))) return; if (await CourseCorequisite.findOne({ where: { courseId, corequisiteCourseId: parsed.data.corequisiteCourseId } })) return conflict(response, 'Course co-requisite already exists'); const row = await CourseCorequisite.create({ ...parsed.data, courseId }); response.status(201).json({ success: true, message: 'Course co-requisite created', data: row }); }
export async function deleteCorequisite(request: Request, response: Response): Promise<void> { const row = await CourseCorequisite.findByPk(requestId(request)); if (!row) return missing(response, 'Course co-requisite not found'); await row.destroy(); response.json({ success: true, message: 'Course co-requisite removed', data: null }); }
export async function createEquivalency(request: Request, response: Response): Promise<void> { const courseId = requestId(request); const parsed = equivalencySchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid course equivalency details', parsed.error.issues); if (!courseId || !(await Course.findOne({ where: { id: courseId, isActive: true, status: 'ACTIVE' } }))) return missing(response, 'Course not found or inactive'); if (!(await ensureCoursePair(courseId, parsed.data.equivalentCourseId, response))) return; if (await CourseEquivalency.findOne({ where: { [Op.or]: [{ courseId, equivalentCourseId: parsed.data.equivalentCourseId }, { courseId: parsed.data.equivalentCourseId, equivalentCourseId: courseId }] } })) return conflict(response, 'Course equivalency already exists'); const row = await CourseEquivalency.create({ ...parsed.data, courseId }); response.status(201).json({ success: true, message: 'Course equivalency created', data: row }); }
export async function deleteEquivalency(request: Request, response: Response): Promise<void> { const row = await CourseEquivalency.findByPk(requestId(request)); if (!row) return missing(response, 'Course equivalency not found'); await row.destroy(); response.json({ success: true, message: 'Course equivalency removed', data: null }); }
