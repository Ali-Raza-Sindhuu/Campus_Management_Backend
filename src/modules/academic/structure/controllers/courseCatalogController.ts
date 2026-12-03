import type { Request, Response } from 'express';
import { Op, UniqueConstraintError } from 'sequelize';
import { z } from 'zod';
import { Course, Department } from '../../../../models/index.js';
import { ConflictError } from '../../../../lib/errors.js';
import { listMeta, parseListQuery } from '../../../../lib/listQuery.js';
import { actorId } from '../../../../lib/apiHelpers.js';
import {
  archiveCourse,
  courseCreateSchema,
  courseDto,
  courseIdSchema,
  courseUpdateSchema,
  createOutcome,
  createCourse,
  deleteCourse,
  deleteOutcome,
  duplicateCourseCode,
  ensureDepartment,
  listOutcomes,
  outcomeCreateSchema,
  outcomeReorderSchema,
  outcomeUpdateSchema,
  reorderOutcomes,
  updateCourse,
  updateOutcome,
} from '../services/courseService.js';

const statusFilter = z.preprocess(
  (value) => typeof value === 'string' ? value.toLowerCase() : value,
  z.enum(['active', 'inactive', 'archived']).optional(),
);

function validation(response: Response, message: string, issues: unknown = []): void {
  response.status(422).json({ success: false, message, errors: issues });
}

function conflict(response: Response, message: string): void {
  response.status(409).json({ success: false, message, errors: [] });
}

function notFound(response: Response, message: string): void {
  response.status(404).json({ success: false, message, errors: [] });
}

function catchServiceError(error: unknown, response: Response): boolean {
  if (error instanceof ConflictError) {
    conflict(response, error.message);
    return true;
  }
  if (error instanceof UniqueConstraintError) {
    conflict(response, 'A course or learning outcome code is already in use');
    return true;
  }
  return false;
}

export async function listCourses(request: Request, response: Response): Promise<void> {
  const requestedSort = typeof request.query.sort === 'string' ? request.query.sort : undefined;
  const sortName = requestedSort?.replace(/^-?title$/, (match) =>
    match.startsWith('-') ? '-name' : 'name',
  );
  const normalizedQuery = {
    ...request.query,
    sort: sortName,
  };
  const query = parseListQuery(
    { query: normalizedQuery },
    {
      sortFields: ['code', 'name', 'creditHours', 'level', 'status', 'createdAt'],
      defaultSort: [['code', 'ASC']],
      filters: z.object({
        departmentId: z.coerce.number().int().positive().optional(),
        level: z.union([z.coerce.number().int(), z.string().trim()]).optional(),
        gradingType: z.enum(['graded', 'pass_fail']).optional(),
        status: statusFilter,
        isActive: z.boolean().optional(),
      }).strict(),
    },
  );
  const status = query.filters.status?.toUpperCase();
  const result = await Course.findAndCountAll({
    where: {
      ...(query.filters.departmentId ? { departmentId: query.filters.departmentId } : {}),
      ...(query.filters.level !== undefined ? { level: String(query.filters.level) } : {}),
      ...(query.filters.gradingType ? { gradingType: query.filters.gradingType } : {}),
      ...(status ? { status } : {}),
      ...(query.q ? { [Op.or]: [
        { code: { [Op.like]: `%${query.q}%` } },
        { name: { [Op.like]: `%${query.q}%` } },
      ] } : {}),
    },
    include: [{ model: Department, as: 'department', required: false }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  const data = await Promise.all(result.rows.map((row) => courseDto(row)));
  response.json({
    success: true,
    message: 'Courses retrieved',
    data,
    meta: listMeta(query, result.count),
  });
}

export async function getCourse(request: Request, response: Response): Promise<void> {
  const id = courseIdSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  const row = await Course.findByPk(id.data, {
    include: [{ model: Department, as: 'department', required: false }],
  });
  if (!row) return notFound(response, 'Course not found');
  response.json({ success: true, message: 'Course retrieved', data: await courseDto(row, true) });
}

export async function createCourseCatalog(request: Request, response: Response): Promise<void> {
  const parsed = courseCreateSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid course details', parsed.error.issues);
  if (!(await ensureDepartment(parsed.data.departmentId))) {
    return validation(response, 'Department must exist and be active', [{ path: ['departmentId'], message: 'Select an active department' }]);
  }
  if (await duplicateCourseCode(parsed.data.code)) {
    return conflict(response, 'Course code already exists');
  }
  try {
    const row = await createCourse(parsed.data, actorId(request));
    const saved = await Course.findByPk(row.id, {
      include: [{ model: Department, as: 'department', required: false }],
    });
    if (!saved) throw new Error('Created course could not be reloaded');
    response.status(201).json({ success: true, message: 'Course created', data: await courseDto(saved, true) });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function updateCourseCatalog(request: Request, response: Response): Promise<void> {
  const id = courseIdSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  const row = await Course.findByPk(id.data);
  if (!row) return notFound(response, 'Course not found');
  const parsed = courseUpdateSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid course details', parsed.error.issues);
  if (parsed.data.departmentId !== undefined && !(await ensureDepartment(parsed.data.departmentId))) {
    return validation(response, 'Department must exist and be active', [{ path: ['departmentId'], message: 'Select an active department' }]);
  }
  if (parsed.data.code && await duplicateCourseCode(parsed.data.code, row.id)) {
    return conflict(response, 'Course code already exists');
  }
  try {
    await updateCourse(row, parsed.data, actorId(request));
    const saved = await Course.findByPk(row.id, {
      include: [{ model: Department, as: 'department', required: false }],
    });
    if (!saved) throw new Error('Updated course could not be reloaded');
    response.json({ success: true, message: 'Course updated', data: await courseDto(saved, true) });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function archiveCourseCatalog(request: Request, response: Response): Promise<void> {
  const id = courseIdSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  const row = await Course.findByPk(id.data);
  if (!row) return notFound(response, 'Course not found');
  try {
    await archiveCourse(row, actorId(request));
    response.json({ success: true, message: 'Course archived', data: await courseDto(row, true) });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function deleteCourseCatalog(request: Request, response: Response): Promise<void> {
  const id = courseIdSchema.safeParse(request.params.id);
  if (!id.success) return notFound(response, 'Course not found');
  const row = await Course.findByPk(id.data);
  if (!row) return notFound(response, 'Course not found');
  try {
    await deleteCourse(row, actorId(request));
    response.json({ success: true, message: 'Course deleted', data: null });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function lookupCourses(_request: Request, response: Response): Promise<void> {
  const rows = await Course.findAll({
    where: { status: 'ACTIVE', isActive: true },
    include: [{ model: Department, as: 'department', attributes: ['id', 'code', 'name'], required: false }],
    order: [['code', 'ASC']],
  });
  const data = await Promise.all(rows.map(async (row) => {
    const dto = await courseDto(row);
    return {
      id: dto.id,
      label: `${dto.code} - ${dto.title}`,
      creditHours: dto.creditHours,
      department: dto.department,
      level: dto.level,
    };
  }));
  response.json({ success: true, message: 'Courses retrieved', data });
}

export async function listCourseOutcomes(request: Request, response: Response): Promise<void> {
  const id = courseIdSchema.safeParse(request.params.courseId);
  if (!id.success) return notFound(response, 'Course not found');
  if (!(await Course.findByPk(id.data))) return notFound(response, 'Course not found');
  response.json({ success: true, message: 'Learning outcomes retrieved', data: await listOutcomes(id.data) });
}

export async function createCourseOutcome(request: Request, response: Response): Promise<void> {
  const id = courseIdSchema.safeParse(request.params.courseId);
  if (!id.success) return notFound(response, 'Course not found');
  if (!(await Course.findByPk(id.data))) return notFound(response, 'Course not found');
  const parsed = outcomeCreateSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid learning outcome', parsed.error.issues);
  try {
    response.status(201).json({
      success: true,
      message: 'Learning outcome created',
      data: await createOutcome(id.data, parsed.data, actorId(request)),
    });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function updateCourseOutcome(request: Request, response: Response): Promise<void> {
  const courseId = courseIdSchema.safeParse(request.params.courseId);
  const outcomeId = courseIdSchema.safeParse(request.params.outcomeId);
  if (!courseId.success || !outcomeId.success) return notFound(response, 'Learning outcome not found');
  const parsed = outcomeUpdateSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid learning outcome', parsed.error.issues);
  try {
    response.json({
      success: true,
      message: 'Learning outcome updated',
      data: await updateOutcome(courseId.data, outcomeId.data, parsed.data, actorId(request)),
    });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function reorderCourseOutcomes(request: Request, response: Response): Promise<void> {
  const courseId = courseIdSchema.safeParse(request.params.courseId);
  if (!courseId.success) return notFound(response, 'Course not found');
  const parsed = outcomeReorderSchema.safeParse(request.body);
  if (!parsed.success) return validation(response, 'Invalid outcome positions', parsed.error.issues);
  try {
    response.json({
      success: true,
      message: 'Learning outcomes reordered',
      data: await reorderOutcomes(courseId.data, parsed.data.outcomes, actorId(request)),
    });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}

export async function deleteCourseOutcome(request: Request, response: Response): Promise<void> {
  const courseId = courseIdSchema.safeParse(request.params.courseId);
  const outcomeId = courseIdSchema.safeParse(request.params.outcomeId);
  if (!courseId.success || !outcomeId.success) return notFound(response, 'Learning outcome not found');
  try {
    await deleteOutcome(courseId.data, outcomeId.data, actorId(request));
    response.json({ success: true, message: 'Learning outcome deleted', data: null });
  } catch (error) {
    if (!catchServiceError(error, response)) throw error;
  }
}
