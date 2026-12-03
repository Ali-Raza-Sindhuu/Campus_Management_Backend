import { Op, QueryTypes } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { ConflictError } from '../../../../lib/errors.js';
import { updateWithVersion } from '../../../../lib/concurrency.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { Course, Department } from '../../../../models/index.js';

export const courseIdSchema = z.coerce.number().int().positive();

const courseInputShape = {
  departmentId: z.coerce.number().int().positive(),
  code: z.string().trim().min(1).max(40).transform((value) => value.toUpperCase()),
  title: z.string().trim().min(2).max(180),
  theoryCreditHours: z.coerce.number().int().min(0).max(30),
  labCreditHours: z.coerce.number().int().min(0).max(30),
  contactHours: z.coerce.number().int().min(0).max(60).nullable().optional(),
  level: z.union([z.coerce.number().int().min(1).max(900), z.string().trim().min(1).max(40)])
    .nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  gradingType: z.enum(['graded', 'pass_fail']),
  status: z.enum(['active', 'inactive', 'archived']).optional(),
};

export const courseCreateSchema = z.object(courseInputShape).strict().superRefine((value, context) => {
  if (value.theoryCreditHours + value.labCreditHours < 1) {
    context.addIssue({ code: 'custom', path: ['labCreditHours'], message: 'A course needs at least one total credit hour' });
  }
});

export const courseUpdateSchema = z.object({
  departmentId: z.coerce.number().int().positive().optional(),
  code: z.string().trim().min(1).max(40).transform((value) => value.toUpperCase()).optional(),
  title: z.string().trim().min(2).max(180).optional(),
  theoryCreditHours: z.coerce.number().int().min(0).max(30).optional(),
  labCreditHours: z.coerce.number().int().min(0).max(30).optional(),
  contactHours: z.coerce.number().int().min(0).max(60).nullable().optional(),
  level: z.union([z.coerce.number().int().min(1).max(900), z.string().trim().min(1).max(40)])
    .nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  gradingType: z.enum(['graded', 'pass_fail']).optional(),
  status: z.enum(['active', 'inactive', 'archived']).optional(),
  version: z.coerce.number().int().min(0),
}).strict();

export const outcomeCreateSchema = z.object({
  code: z.string().trim().min(1).max(30).transform((value) => value.toUpperCase()),
  description: z.string().trim().min(2).max(5000),
  position: z.coerce.number().int().positive().max(1000).optional(),
}).strict();

export const outcomeUpdateSchema = z.object({
  code: z.string().trim().min(1).max(30).transform((value) => value.toUpperCase()).optional(),
  description: z.string().trim().min(2).max(5000).optional(),
  position: z.coerce.number().int().positive().max(1000).optional(),
}).strict();

export const outcomeReorderSchema = z.object({
  outcomes: z.array(z.object({
    id: z.coerce.number().int().positive(),
    position: z.coerce.number().int().positive().max(1000),
  }).strict()).min(1).max(1000),
}).strict();

export type CourseCreate = z.infer<typeof courseCreateSchema>;
export type CourseUpdate = z.infer<typeof courseUpdateSchema>;

type CourseUsage = {
  curriculumItems: number;
  prerequisiteRows: number;
  offerings: number;
  enrollments: number;
};

export type CourseDto = {
  id: number;
  departmentId: number;
  department: { id: number; code: string; name: string } | null;
  code: string;
  title: string;
  theoryCreditHours: number;
  labCreditHours: number;
  creditHours: number;
  contactHours: number | null;
  level: number | string | null;
  description: string | null;
  gradingType: 'graded' | 'pass_fail';
  status: 'active' | 'inactive' | 'archived';
  version: number;
  outcomes?: CourseOutcomeDto[];
  usage?: CourseUsage & { activeCurriculumItems: number; openOfferings: number };
};

export type CourseOutcomeDto = {
  id: number;
  courseId: number;
  code: string;
  description: string;
  position: number;
};

function statusFromRow(row: Course): 'active' | 'inactive' | 'archived' {
  const raw = String(row.status ?? '').toUpperCase();
  if (raw === 'ARCHIVED') return 'archived';
  if (raw === 'INACTIVE' || !row.isActive) return 'inactive';
  return 'active';
}

function levelFromRow(value: string | null): number | string | null {
  if (value === null) return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) && String(numeric) === value ? numeric : value;
}

export async function courseDto(row: Course, includeUsage = false): Promise<CourseDto> {
  const department = row.get('department') as Department | undefined;
  const usage = includeUsage ? await courseUsage(row.id) : null;
  const outcomes = includeUsage ? await listOutcomes(row.id) : undefined;
  return {
    id: row.id,
    departmentId: row.departmentId,
    department: department ? { id: department.id, code: department.code, name: department.name } : null,
    code: row.code,
    title: row.name,
    theoryCreditHours: row.theoryCreditHours,
    labCreditHours: row.practicalCreditHours,
    creditHours: row.creditHours,
    contactHours: row.contactHoursPerWeek,
    level: levelFromRow(row.level),
    description: row.description,
    gradingType: row.gradingType,
    status: statusFromRow(row),
    version: row.version,
    ...(outcomes ? { outcomes } : {}),
    ...(usage ? {
      usage: {
        ...usage,
        activeCurriculumItems: usage.curriculumItems,
        openOfferings: usage.offerings,
      },
    } : {}),
  };
}

export async function courseUsage(courseId: number): Promise<CourseUsage & { activeCurriculumItems: number; openOfferings: number }> {
  const rows = await sequelize.query<{
    curriculumItems: number;
    prerequisiteRows: number;
    offerings: number;
    enrollments: number;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM curriculum_courses WHERE course_id = :courseId) AS curriculumItems,
      (SELECT COUNT(*) FROM course_prerequisites WHERE course_id = :courseId OR prerequisite_course_id = :courseId) AS prerequisiteRows,
      (SELECT COUNT(*) FROM course_offerings WHERE course_id = :courseId) AS offerings,
      (SELECT COUNT(*) FROM student_course_registrations WHERE course_id = :courseId) AS enrollments
  `, { replacements: { courseId }, type: QueryTypes.SELECT });
  const activeCurriculumItems = await sequelize.query<{ count: number }>(`
    SELECT COUNT(*) AS count
    FROM curriculum_courses cc
    JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
    JOIN curriculum_versions cv ON cv.id = cs.curriculum_version_id
    WHERE cc.course_id = :courseId
      AND cv.status IN ('PENDING_REVIEW','APPROVED','PUBLISHED','ACTIVE')
  `, { replacements: { courseId }, type: QueryTypes.SELECT });
  const openOfferings = await sequelize.query<{ count: number }>(`
    SELECT COUNT(*) AS count FROM course_offerings
    WHERE course_id = :courseId AND status = 'OPEN'
  `, { replacements: { courseId }, type: QueryTypes.SELECT });
  const row = rows[0];
  return {
    curriculumItems: Number(row?.curriculumItems ?? 0),
    prerequisiteRows: Number(row?.prerequisiteRows ?? 0),
    offerings: Number(row?.offerings ?? 0),
    enrollments: Number(row?.enrollments ?? 0),
    activeCurriculumItems: Number(activeCurriculumItems[0]?.count ?? 0),
    openOfferings: Number(openOfferings[0]?.count ?? 0),
  };
}

export async function listOutcomes(courseId: number): Promise<CourseOutcomeDto[]> {
  const rows = await sequelize.query<{
    id: number; course_id: number; code: string; outcome: string; position: number;
  }>(`
    SELECT id, course_id, code, outcome, COALESCE(position, display_order) AS position
    FROM course_learning_outcomes
    WHERE course_id = :courseId
    ORDER BY COALESCE(position, display_order), id
  `, { replacements: { courseId }, type: QueryTypes.SELECT });
  return rows.map((row) => ({
    id: Number(row.id),
    courseId: Number(row.course_id),
    code: row.code,
    description: row.outcome,
    position: Number(row.position),
  }));
}

export async function ensureDepartment(departmentId: number): Promise<boolean> {
  return Boolean(await Department.findOne({ where: { id: departmentId, isActive: true } }));
}

export async function duplicateCourseCode(code: string, excludeId?: number): Promise<boolean> {
  const row = await Course.findOne({
    where: {
      code: { [Op.like]: code },
      ...(excludeId ? { id: { [Op.ne]: excludeId } } : {}),
    },
  });
  return Boolean(row);
}

export async function createCourse(data: CourseCreate, actorId: number | null): Promise<Course> {
  const creditHours = data.theoryCreditHours + data.labCreditHours;
  return sequelize.transaction(async (transaction) => {
    const row = await Course.create({
      departmentId: data.departmentId,
      code: data.code,
      name: data.title,
      theoryCreditHours: data.theoryCreditHours,
      practicalCreditHours: data.labCreditHours,
      creditHours,
      contactHoursPerWeek: data.contactHours ?? null,
      level: data.level === null || data.level === undefined ? null : String(data.level),
      description: data.description ?? null,
      gradingType: data.gradingType,
      gradingMode: data.gradingType === 'pass_fail' ? 'PASS_FAIL' : 'LETTER',
      status: data.status ? data.status.toUpperCase() : 'ACTIVE',
      isActive: data.status !== 'inactive' && data.status !== 'archived',
      isCreditBearing: creditHours > 0,
      createdBy: actorId,
      updatedBy: actorId,
    }, { transaction });
    await audit(actorId, 'COURSE_CREATED', 'Course', row.id, data, transaction);
    return row;
  });
}

export async function updateCourse(
  row: Course,
  data: CourseUpdate,
  actorId: number | null,
): Promise<Course> {
  const { version, ...changes } = data;
  const creditChange = changes.theoryCreditHours !== undefined
    || changes.labCreditHours !== undefined;
  if (creditChange) {
    const theory = changes.theoryCreditHours ?? row.theoryCreditHours;
    const lab = changes.labCreditHours ?? row.practicalCreditHours;
    const total = theory + lab;
    if (total < 1) throw new ConflictError('A course needs at least one total credit hour');
    const active = await sequelize.query<{ count: number }>(`
      SELECT COUNT(*) AS count
      FROM curriculum_courses cc
      JOIN curriculum_semesters cs ON cs.id = cc.curriculum_semester_id
      JOIN curriculum_versions cv ON cv.id = cs.curriculum_version_id
      WHERE cc.course_id = :courseId
        AND cv.status IN ('PENDING_REVIEW','APPROVED','PUBLISHED','ACTIVE')
    `, { replacements: { courseId: row.id }, type: QueryTypes.SELECT });
    if (Number(active[0]?.count ?? 0) > 0) {
      throw new ConflictError('This course is used in an approved or active curriculum, so its credit hours cannot change.');
    }
  }

  const patch: Record<string, unknown> = {};
  if (changes.departmentId !== undefined) patch.departmentId = changes.departmentId;
  if (changes.code !== undefined) patch.code = changes.code;
  if (changes.title !== undefined) patch.name = changes.title;
  if (changes.theoryCreditHours !== undefined) patch.theoryCreditHours = changes.theoryCreditHours;
  if (changes.labCreditHours !== undefined) patch.practicalCreditHours = changes.labCreditHours;
  if (changes.contactHours !== undefined) patch.contactHoursPerWeek = changes.contactHours;
  if (changes.level !== undefined) patch.level = changes.level === null ? null : String(changes.level);
  if (changes.description !== undefined) patch.description = changes.description;
  if (changes.gradingType !== undefined) {
    patch.gradingType = changes.gradingType;
    patch.gradingMode = changes.gradingType === 'pass_fail' ? 'PASS_FAIL' : 'LETTER';
  }
  if (changes.status !== undefined) {
    patch.status = changes.status.toUpperCase();
    patch.isActive = changes.status === 'active';
  }

  const theory = changes.theoryCreditHours ?? row.theoryCreditHours;
  const lab = changes.labCreditHours ?? row.practicalCreditHours;
  patch.creditHours = theory + lab;
  patch.isCreditBearing = theory + lab > 0;
  patch.updatedBy = actorId;

  return sequelize.transaction(async (transaction) => {
    await updateWithVersion(row, version, patch, transaction);
    await audit(actorId, 'COURSE_UPDATED', 'Course', row.id, patch, transaction);
    return row;
  });
}

export async function archiveCourse(row: Course, actorId: number | null): Promise<void> {
  const usage = await courseUsage(row.id);
  if (usage.activeCurriculumItems > 0 || usage.openOfferings > 0) {
    throw new ConflictError(
      `Cannot archive this course: ${usage.activeCurriculumItems} active curriculum item(s) and ${usage.openOfferings} open offering(s) use it.`,
    );
  }
  await sequelize.transaction(async (transaction) => {
    await row.update({ status: 'ARCHIVED', isActive: false, updatedBy: actorId }, { transaction });
    await audit(actorId, 'COURSE_ARCHIVED', 'Course', row.id, usage, transaction);
  });
}

export async function deleteCourse(row: Course, actorId: number | null): Promise<void> {
  const usage = await courseUsage(row.id);
  const used = usage.curriculumItems + usage.prerequisiteRows + usage.offerings + usage.enrollments;
  if (used > 0) {
    throw new ConflictError(
      `Cannot delete this course: ${usage.curriculumItems} curriculum item(s), ${usage.prerequisiteRows} prerequisite row(s), ${usage.offerings} offering(s), and ${usage.enrollments} enrollment(s) use it.`,
    );
  }
  await sequelize.transaction(async (transaction) => {
    await audit(actorId, 'COURSE_DELETED', 'Course', row.id, usage, transaction);
    await row.destroy({ transaction });
  });
}

export async function createOutcome(
  courseId: number,
  data: z.infer<typeof outcomeCreateSchema>,
  actorId: number | null,
): Promise<CourseOutcomeDto> {
  return sequelize.transaction(async (transaction) => {
    const existingCode = await sequelize.query<{ id: number }>(
      'SELECT id FROM course_learning_outcomes WHERE course_id = :courseId AND LOWER(code) = LOWER(:code) LIMIT 1',
      { replacements: { courseId, code: data.code }, type: QueryTypes.SELECT, transaction },
    );
    if (existingCode.length) throw new ConflictError('A learning outcome with this code already exists for the course');
    const position = data.position
      ?? Number(await sequelize.query<{ nextPosition: number }>(
        'SELECT COALESCE(MAX(COALESCE(position, display_order)), 0) + 1 AS nextPosition FROM course_learning_outcomes WHERE course_id = :courseId',
        { replacements: { courseId }, type: QueryTypes.SELECT, transaction },
      ).then((rows) => rows[0]?.nextPosition ?? 1));
    const [id] = await sequelize.query(
      `INSERT INTO course_learning_outcomes
       (course_id, code, outcome, display_order, position, created_by, updated_by, created_at, updated_at)
       VALUES (:courseId, :code, :description, :position, :position, :actorId, :actorId, NOW(), NOW())`,
      { replacements: { courseId, code: data.code, description: data.description, position, actorId }, type: QueryTypes.INSERT, transaction },
    );
    await audit(actorId, 'COURSE_OUTCOME_CREATED', 'CourseLearningOutcome', id, { courseId, ...data, position }, transaction);
    return { id: Number(id), courseId, code: data.code, description: data.description, position };
  });
}

export async function updateOutcome(
  courseId: number,
  outcomeId: number,
  data: z.infer<typeof outcomeUpdateSchema>,
  actorId: number | null,
): Promise<CourseOutcomeDto> {
  return sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<{ id: number; code: string; outcome: string; position: number }>(
      'SELECT id, code, outcome, COALESCE(position, display_order) AS position FROM course_learning_outcomes WHERE id = :outcomeId AND course_id = :courseId LIMIT 1',
      { replacements: { outcomeId, courseId }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new ConflictError('Learning outcome not found');
    if (data.code) {
      const duplicate = await sequelize.query<{ id: number }>(
        'SELECT id FROM course_learning_outcomes WHERE course_id = :courseId AND LOWER(code) = LOWER(:code) AND id <> :outcomeId LIMIT 1',
        { replacements: { courseId, code: data.code, outcomeId }, type: QueryTypes.SELECT, transaction },
      );
      if (duplicate.length) throw new ConflictError('A learning outcome with this code already exists for the course');
    }
    const row = rows[0];
    const code = data.code ?? row.code;
    const description = data.description ?? row.outcome;
    const position = data.position ?? Number(row.position);
    await sequelize.query(
      'UPDATE course_learning_outcomes SET code = :code, outcome = :description, display_order = :position, position = :position, updated_by = :actorId, updated_at = NOW() WHERE id = :outcomeId AND course_id = :courseId',
      { replacements: { code, description, position, actorId, outcomeId, courseId }, type: QueryTypes.UPDATE, transaction },
    );
    await audit(actorId, 'COURSE_OUTCOME_UPDATED', 'CourseLearningOutcome', outcomeId, { courseId, code, description, position }, transaction);
    return { id: outcomeId, courseId, code, description, position };
  });
}

export async function deleteOutcome(courseId: number, outcomeId: number, actorId: number | null): Promise<void> {
  await sequelize.transaction(async (transaction) => {
    const rows = await sequelize.query<{ id: number }>(
      'SELECT id FROM course_learning_outcomes WHERE id = :outcomeId AND course_id = :courseId LIMIT 1',
      { replacements: { outcomeId, courseId }, type: QueryTypes.SELECT, transaction },
    );
    if (!rows.length) throw new ConflictError('Learning outcome not found');
    await sequelize.query(
      'DELETE FROM course_learning_outcomes WHERE id = :outcomeId AND course_id = :courseId',
      { replacements: { outcomeId, courseId }, type: QueryTypes.DELETE, transaction },
    );
    await audit(actorId, 'COURSE_OUTCOME_DELETED', 'CourseLearningOutcome', outcomeId, { courseId }, transaction);
  });
}

export async function reorderOutcomes(
  courseId: number,
  outcomes: z.infer<typeof outcomeReorderSchema>['outcomes'],
  actorId: number | null,
): Promise<CourseOutcomeDto[]> {
  await sequelize.transaction(async (transaction) => {
    const ids = outcomes.map((item) => item.id);
    const rows = await sequelize.query<{ id: number }>(
      'SELECT id FROM course_learning_outcomes WHERE course_id = :courseId AND id IN (:ids)',
      { replacements: { courseId, ids }, type: QueryTypes.SELECT, transaction },
    );
    if (rows.length !== ids.length) throw new ConflictError('One or more learning outcomes do not belong to this course');
    for (const item of outcomes) {
      await sequelize.query(
        'UPDATE course_learning_outcomes SET display_order = :position, position = :position, updated_by = :actorId, updated_at = NOW() WHERE id = :id AND course_id = :courseId',
        { replacements: { position: item.position, actorId, id: item.id, courseId }, type: QueryTypes.UPDATE, transaction },
      );
    }
    await audit(actorId, 'COURSE_OUTCOMES_REORDERED', 'Course', courseId, { outcomes }, transaction);
  });
  return listOutcomes(courseId);
}
