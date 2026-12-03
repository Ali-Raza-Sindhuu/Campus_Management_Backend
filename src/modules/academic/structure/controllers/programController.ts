import type { Request, Response } from 'express';
import { Op, UniqueConstraintError, type WhereOptions } from 'sequelize';
import { z } from 'zod';
import { fail, ok, notFound } from '../../../../lib/apiHelpers.js';
import { listBooleanFilter, listMeta, parseListQuery } from '../../../../lib/listQuery.js';
import { DegreeLevel, Department, Program } from '../../../../models/index.js';
import { effectiveProgramMinimumCgpa, resolveProgramMinimumCgpa } from '../services/programMinimumCgpa.js';

const idSchema = z.coerce.number().int().positive();
const programInputSchema = z.object({
  code: z.string().trim().min(2).max(10).regex(/^[A-Z0-9-]+$/, 'Use 2-10 uppercase letters, digits, or hyphens'),
  shortName: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(150),
  departmentId: idSchema,
  degreeLevelId: idSchema,
  launchedOn: z.string().date().nullable().optional(),
  durationSemesters: z.coerce.number().int().min(1),
  maxDurationSemesters: z.coerce.number().int().min(1),
  totalCreditHours: z.coerce.number().int().min(1),
  minGraduationCgpa: z.coerce.number().min(0).max(4).multipleOf(0.01).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  isActive: z.boolean().optional(),
}).strict().superRefine((value, context) => {
  if (value.maxDurationSemesters < value.durationSemesters) {
    context.addIssue({
      code: 'custom',
      path: ['maxDurationSemesters'],
      message: 'Maximum duration must be at least the duration',
    });
  }
  if (value.launchedOn && value.launchedOn > todayIso()) {
    context.addIssue({
      code: 'custom',
      path: ['launchedOn'],
      message: 'Launched date cannot be in the future',
    });
  }
});

const programListFilters = z.object({
  status: z.preprocess(
    (value) => typeof value === 'string' && value.toLowerCase() === 'all' ? undefined : typeof value === 'string' ? value.toLowerCase() : value,
    z.enum(['active', 'inactive']).optional(),
  ),
  departmentId: idSchema.optional(),
  degreeLevelId: idSchema.optional(),
  isActive: listBooleanFilter.optional(),
}).strict();

const statusInputSchema = z.union([
  z.object({ isActive: z.boolean() }).strict(),
  z.object({ status: z.enum(['active', 'inactive', 'ACTIVE', 'INACTIVE']) }).strict(),
]).transform((value) => 'isActive' in value
  ? value.isActive
  : value.status.toLowerCase() === 'active');

const todayIso = (): string => new Date().toISOString().slice(0, 10);
const actorId = (request: Request): number | null => request.authenticatedUser?.id ?? null;

function validationFailure(response: Response, message: string, issues: unknown): void {
  fail(response, message, issues);
}

function uniqueFailure(response: Response, field: 'code' | 'name'): void {
  response.status(409).json({
    success: false,
    message: field === 'code' ? 'Program code is already in use' : 'Program name is already in this department',
    errors: [{ code: 'custom', path: [field], message: field === 'code' ? 'Code must be unique' : 'Name must be unique within the department' }],
  });
}

function uniqueConstraintField(error: UniqueConstraintError): 'code' | 'name' {
  const fields = error.errors.map((issue) => issue.path ?? '').join(',').toLowerCase();
  return fields.includes('name') || fields.includes('department_id') ? 'name' : 'code';
}

async function validateReferences(
  departmentId: number,
  degreeLevelId: number,
  response: Response,
): Promise<boolean> {
  const [department, degreeLevel] = await Promise.all([
    Department.findOne({ where: { id: departmentId, isActive: true } }),
    DegreeLevel.findOne({ where: { id: degreeLevelId, status: 'active' } }),
  ]);
  if (!department) {
    validationFailure(response, 'Department must exist and be active', [{
      code: 'custom',
      path: ['departmentId'],
      message: 'Select an active department',
    }]);
    return false;
  }
  if (!degreeLevel) {
    validationFailure(response, 'Degree level must exist and be active', [{
      code: 'custom',
      path: ['degreeLevelId'],
      message: 'Select an active degree level',
    }]);
    return false;
  }
  return true;
}

async function validateUniqueFields(
  values: { code: string; name: string; departmentId: number },
  response: Response,
  excludingId?: number,
): Promise<boolean> {
  const exclude = excludingId === undefined ? {} : { id: { [Op.ne]: excludingId } };
  if (await Program.findOne({ where: { code: values.code, ...exclude } })) {
    uniqueFailure(response, 'code');
    return false;
  }
  if (await Program.findOne({
    where: { departmentId: values.departmentId, name: values.name, ...exclude },
  })) {
    uniqueFailure(response, 'name');
    return false;
  }
  return true;
}

async function serializePrograms(rows: Program[]): Promise<Record<string, unknown>[]> {
  return rows.map((row) => {
    const department = row.get('department') as Department | null;
    const degreeLevel = row.get('degreeLevel') as DegreeLevel | null;
    return {
      id: row.id,
      code: row.code,
      shortName: row.shortName,
      name: row.name,
      departmentId: row.departmentId,
      departmentName: department?.name ?? null,
      degreeLevelId: row.degreeLevelId,
      degreeLevel: degreeLevel ? { id: degreeLevel.id, code: degreeLevel.code, name: degreeLevel.name } : null,
      degreeLevelName: degreeLevel?.name ?? null,
      launchedOn: row.launchedOn,
      durationSemesters: row.durationSemesters,
      maxDurationSemesters: row.maxDurationSemesters,
      totalCreditHours: row.totalCreditHours,
      description: row.description,
      isActive: row.isActive,
      minGraduationCgpa: effectiveProgramMinimumCgpa(row.minGraduationCgpa, degreeLevel?.minGraduationCgpa),
      createdAt: row.get('createdAt'),
      updatedAt: row.get('updatedAt'),
    };
  });
}

const programIncludes = [
  { model: Department, as: 'department', attributes: ['id', 'name'], required: false },
  { model: DegreeLevel, as: 'degreeLevel', attributes: ['id', 'code', 'name', 'minGraduationCgpa', 'status'], required: false },
];

function validateDegreeLevelLimits(
  level: DegreeLevel,
  values: { durationSemesters: number; maxDurationSemesters: number; totalCreditHours: number; minGraduationCgpa?: number | null },
  response: Response,
): boolean {
  const issues: Array<{ code: 'custom'; path: string[]; message: string }> = [];
  if (level.maxDurationSemesters != null && values.durationSemesters > level.maxDurationSemesters) {
    issues.push({
      code: 'custom',
      path: ['durationSemesters'],
      message: `Duration cannot exceed ${level.maxDurationSemesters} semesters for ${level.name}`,
    });
  }
  if (level.maxDurationSemesters != null && values.maxDurationSemesters > level.maxDurationSemesters) {
    issues.push({
      code: 'custom',
      path: ['maxDurationSemesters'],
      message: `Maximum duration cannot exceed ${level.maxDurationSemesters} semesters for ${level.name}`,
    });
  }
  if (level.minCreditHours != null && values.totalCreditHours < level.minCreditHours) {
    issues.push({
      code: 'custom',
      path: ['totalCreditHours'],
      message: `Credit hours cannot be below ${level.minCreditHours} for ${level.name}`,
    });
  }
  if (level.maxCreditHours != null && values.totalCreditHours > level.maxCreditHours) {
    issues.push({
      code: 'custom',
      path: ['totalCreditHours'],
      message: `Credit hours cannot exceed ${level.maxCreditHours} for ${level.name}`,
    });
  }
  try {
    resolveProgramMinimumCgpa(level, values.minGraduationCgpa);
  } catch (error) {
    issues.push({
      code: 'custom',
      path: ['minGraduationCgpa'],
      message: error instanceof Error ? error.message : 'Minimum CGPA is below the degree-level minimum',
    });
  }
  if (issues.length) {
    validationFailure(response, 'Program values are outside the degree level rules', issues);
    return false;
  }
  return true;
}

export async function listPrograms(request: Request, response: Response): Promise<void> {
  const listRequest: Pick<Request, 'query'> = {
    query: {
      ...request.query,
      q: request.query.q ?? request.query.search,
      departmentId: request.query.departmentId ?? request.query.department_id,
      degreeLevelId: request.query.degreeLevelId ?? request.query.degree_level_id,
    },
  };
  const query = parseListQuery(listRequest, {
    sortFields: ['code', 'name', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: programListFilters,
  });
  const { pageSize, offset, filters } = query;
  const isActive = filters.status ? filters.status === 'active' : filters.isActive;
  const where: WhereOptions = {
    ...(filters.departmentId ? { departmentId: filters.departmentId } : {}),
    ...(filters.degreeLevelId ? { degreeLevelId: filters.degreeLevelId } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
    ...(query.q ? {
      [Op.or]: [
        { code: { [Op.like]: `%${query.q}%` } },
        { name: { [Op.like]: `%${query.q}%` } },
        { '$department.name$': { [Op.like]: `%${query.q}%` } },
      ],
    } : {}),
  };

  const result = await Program.findAndCountAll({
    where,
    include: programIncludes,
    order: query.order,
    limit: pageSize,
    offset,
    distinct: true,
  });
  const rows = await serializePrograms(result.rows);
  ok(response, 'Programs retrieved', rows, {
    meta: listMeta(query, result.count),
  });
}

export async function getProgram(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid program id', id.error.issues);
  const row = await Program.findByPk(id.data, { include: programIncludes });
  if (!row) return notFound(response, 'Program not found');
  const [data] = await serializePrograms([row]);
  ok(response, 'Program retrieved', data);
}

export async function createProgram(request: Request, response: Response): Promise<void> {
  const parsed = programInputSchema.safeParse(request.body);
  if (!parsed.success) return validationFailure(response, 'Invalid program details', parsed.error.issues);
  if (!(await validateReferences(parsed.data.departmentId, parsed.data.degreeLevelId, response))) return;
  const degreeLevel = await DegreeLevel.findByPk(parsed.data.degreeLevelId);
  if (!degreeLevel || !validateDegreeLevelLimits(degreeLevel, parsed.data, response)) return;
  const minGraduationCgpa = resolveProgramMinimumCgpa(degreeLevel, parsed.data.minGraduationCgpa);
  if (!(await validateUniqueFields(parsed.data, response))) return;

  try {
    const row = await Program.create({
      ...parsed.data,
      minGraduationCgpa,
      launchedOn: parsed.data.launchedOn ?? null,
      description: parsed.data.description ?? null,
      isActive: parsed.data.isActive ?? true,
      totalSemesters: parsed.data.durationSemesters,
      maximumSemesters: parsed.data.maxDurationSemesters,
      creditHours: parsed.data.totalCreditHours,
      duration: `${parsed.data.durationSemesters} semesters`,
      createdBy: actorId(request),
      updatedBy: actorId(request),
    });
    const saved = await Program.findByPk(row.id, { include: programIncludes });
    if (!saved) throw new Error('Created program could not be reloaded');
    const [data] = await serializePrograms([saved]);
    ok(response, 'Program created', data, {}, 201);
  } catch (error) {
    if (error instanceof UniqueConstraintError) return uniqueFailure(response, uniqueConstraintField(error));
    throw error;
  }
}

export async function updateProgram(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid program id', id.error.issues);
  const row = await Program.findByPk(id.data);
  if (!row) return notFound(response, 'Program not found');

  const parsed = programInputSchema.safeParse(request.body);
  if (!parsed.success) return validationFailure(response, 'Invalid program details', parsed.error.issues);
  if (!(await validateReferences(parsed.data.departmentId, parsed.data.degreeLevelId, response))) return;
  const degreeLevel = await DegreeLevel.findByPk(parsed.data.degreeLevelId);
  const degreeChanged = parsed.data.degreeLevelId !== row.degreeLevelId;
  const ruleChanged = parsed.data.minGraduationCgpa !== undefined || degreeChanged;
  const minimumOverride = parsed.data.minGraduationCgpa !== undefined
    ? parsed.data.minGraduationCgpa
    : degreeChanged
      ? null
      : row.minGraduationCgpa;
  if (!degreeLevel || !validateDegreeLevelLimits(
    degreeLevel,
    ruleChanged ? { ...parsed.data, minGraduationCgpa: minimumOverride } : parsed.data,
    response,
  )) return;
  const minGraduationCgpa = ruleChanged
    ? resolveProgramMinimumCgpa(degreeLevel, minimumOverride)
    : effectiveProgramMinimumCgpa(row.minGraduationCgpa, degreeLevel.minGraduationCgpa);
  if (!(await validateUniqueFields(parsed.data, response, row.id))) return;

  try {
    await row.update({
      ...parsed.data,
      minGraduationCgpa,
      launchedOn: parsed.data.launchedOn ?? null,
      description: parsed.data.description ?? null,
      totalSemesters: parsed.data.durationSemesters,
      maximumSemesters: parsed.data.maxDurationSemesters,
      creditHours: parsed.data.totalCreditHours,
      duration: `${parsed.data.durationSemesters} semesters`,
      updatedBy: actorId(request),
    });
    const saved = await Program.findByPk(row.id, { include: programIncludes });
    if (!saved) throw new Error('Updated program could not be reloaded');
    const [data] = await serializePrograms([saved]);
    ok(response, 'Program updated', data);
  } catch (error) {
    if (error instanceof UniqueConstraintError) return uniqueFailure(response, uniqueConstraintField(error));
    throw error;
  }
}

export async function updateProgramStatus(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  const parsed = statusInputSchema.safeParse(request.body);
  if (!id.success) return fail(response, 'Invalid program id', id.error.issues);
  if (!parsed.success) return validationFailure(response, 'Invalid program status', parsed.error.issues);
  const row = await Program.findByPk(id.data);
  if (!row) return notFound(response, 'Program not found');
  await row.update({ isActive: parsed.data, updatedBy: actorId(request) });
  ok(response, 'Program status updated', { id: row.id, isActive: row.isActive });
}

export async function deleteProgram(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid program id', id.error.issues);
  const row = await Program.findByPk(id.data);
  if (!row) return notFound(response, 'Program not found');
  await row.update({ isActive: false, isPublic: false, updatedBy: actorId(request) });
  ok(response, 'Program archived', { id: row.id, isActive: row.isActive });
}

export async function getActiveDegreeLevelRule(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid degree level id', id.error.issues);
  const level = await DegreeLevel.findOne({ where: { id: id.data, status: 'active' } });
  if (!level) return notFound(response, 'Degree level not found or inactive');
  ok(response, 'Active degree level rule retrieved', {
    id: level.id,
    degreeLevelId: level.id,
    minCgpa: level.minGraduationCgpa,
    defaultDurationSemesters: level.defaultDurationSemesters,
    defaultMaxDurationSemesters: level.maxDurationSemesters,
    defaultTotalCreditHours: level.minCreditHours,
    maxDurationSemesters: level.maxDurationSemesters,
    minCreditHours: level.minCreditHours,
    maxCreditHours: level.maxCreditHours,
    minGraduationCgpa: level.minGraduationCgpa,
  });
}
