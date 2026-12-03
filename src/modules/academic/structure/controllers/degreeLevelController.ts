import type { Request, Response } from 'express';
import { Op, QueryTypes, UniqueConstraintError } from 'sequelize';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { conflict, fail, idSchema, notFound, ok, actorId } from '../../../../lib/apiHelpers.js';
import { listMeta, parseListQuery } from '../../../../lib/listQuery.js';
import { DegreeLevel, Program } from '../../../../models/index.js';
import { audit } from '../../../../services/admission/auditLog.js';

const nullableInteger = z.coerce.number().int().min(1).nullable().optional();
const degreeLevelInput = z.object({
  code: z.string().trim().min(2).max(10).transform((code) => code.toUpperCase())
    .pipe(z.string().regex(/^[A-Z0-9-]+$/, 'Use 2-10 uppercase letters, digits, or hyphens')),
  name: z.string().trim().min(1).max(120),
  rank: z.coerce.number().int().min(1),
  defaultDurationSemesters: nullableInteger,
  maxDurationSemesters: nullableInteger,
  minCreditHours: nullableInteger,
  maxCreditHours: nullableInteger,
  minGraduationCgpa: z.coerce.number().min(0).max(4).multipleOf(0.01).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(['active', 'inactive']).default('active'),
}).strict().superRefine((value, context) => {
  if (value.defaultDurationSemesters != null && value.maxDurationSemesters != null
    && value.maxDurationSemesters < value.defaultDurationSemesters) {
    context.addIssue({ code: 'custom', path: ['maxDurationSemesters'], message: 'Maximum duration must be at least the default duration' });
  }
  if (value.minCreditHours != null && value.maxCreditHours != null && value.minCreditHours > value.maxCreditHours) {
    context.addIssue({ code: 'custom', path: ['maxCreditHours'], message: 'Maximum credit hours must be at least the minimum credit hours' });
  }
});

const listFilters = z.object({
  status: z.preprocess(
    (value) => typeof value === 'string' && value.toLowerCase() === 'all' ? undefined : value,
    z.enum(['active', 'inactive', 'archived']).optional(),
  ),
}).strict();

type DegreeLevelRow = {
  id: number;
  code: string;
  name: string;
  rank: number | null;
  defaultDurationSemesters: number | null;
  maxDurationSemesters: number | null;
  minCreditHours: number | null;
  maxCreditHours: number | null;
  minGraduationCgpa: number | null;
  description: string | null;
  status: 'active' | 'inactive' | 'archived';
  programCount?: number;
};

function degreeLevelDto(row: DegreeLevel, programCount = 0): DegreeLevelRow {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    rank: row.rank,
    defaultDurationSemesters: row.defaultDurationSemesters,
    maxDurationSemesters: row.maxDurationSemesters,
    minCreditHours: row.minCreditHours,
    maxCreditHours: row.maxCreditHours,
    minGraduationCgpa: row.minGraduationCgpa,
    description: row.description,
    status: row.status,
    programCount,
  };
}

async function programCounts(ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = await sequelize.query<{ degreeLevelId: number; programCount: number }>(
    'SELECT degree_level_id AS degreeLevelId, COUNT(*) AS programCount FROM programs WHERE degree_level_id IN (:ids) GROUP BY degree_level_id',
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [Number(row.degreeLevelId), Number(row.programCount)]));
}

function uniqueConflict(response: Response, field: 'code' | 'name' | 'rank'): void {
  const labels = {
    code: ['Degree level code is already in use', 'Code must be unique'],
    name: ['Degree level name is already in use', 'Name must be unique'],
    rank: ['Degree level rank is already in use', 'Rank must be unique'],
  } as const;
  fail(response, labels[field][0], [{ code: 'custom', path: [field], message: labels[field][1] }], 409);
}

function constraintField(error: UniqueConstraintError): 'code' | 'name' | 'rank' {
  const fields = error.errors.map((issue) => issue.path ?? '').join(',').toLowerCase();
  if (fields.includes('name')) return 'name';
  if (fields.includes('rank')) return 'rank';
  return 'code';
}

export async function listDegreeLevels(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(
    { query: { ...request.query, q: request.query.q ?? request.query.search } },
    { sortFields: ['rank', 'name', 'code'], defaultSort: [['rank', 'ASC']], filters: listFilters },
  );
  const where = {
    ...(query.filters.status ? { status: query.filters.status } : {}),
    ...(query.q ? { [Op.or]: [
      { code: { [Op.like]: `%${query.q}%` } },
      { name: { [Op.like]: `%${query.q}%` } },
    ] } : {}),
  };
  const result = await DegreeLevel.findAndCountAll({
    where,
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  const counts = await programCounts(result.rows.map((row) => row.id));
  ok(response, 'Degree levels retrieved', result.rows.map((row) => degreeLevelDto(row, counts.get(row.id) ?? 0)), {
    meta: listMeta(query, result.count),
  });
}

export async function getDegreeLevel(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid degree level id', id.error.issues);
  const row = await DegreeLevel.findByPk(id.data);
  if (!row) return notFound(response, 'Degree level not found');
  const count = await Program.count({ where: { degreeLevelId: row.id } });
  ok(response, 'Degree level retrieved', degreeLevelDto(row, count));
}

export async function createDegreeLevel(request: Request, response: Response): Promise<void> {
  const parsed = degreeLevelInput.safeParse(request.body);
  if (!parsed.success) return fail(response, 'Invalid degree level details', parsed.error.issues);
  try {
    const row = await DegreeLevel.create({
      ...parsed.data,
      defaultDurationSemesters: parsed.data.defaultDurationSemesters ?? null,
      maxDurationSemesters: parsed.data.maxDurationSemesters ?? null,
      minCreditHours: parsed.data.minCreditHours ?? null,
      maxCreditHours: parsed.data.maxCreditHours ?? null,
      minGraduationCgpa: parsed.data.minGraduationCgpa ?? null,
      description: parsed.data.description ?? null,
      createdBy: actorId(request),
      updatedBy: actorId(request),
    });
    await audit(actorId(request), 'DEGREE_LEVEL_CREATED', 'DegreeLevel', row.id, parsed.data);
    ok(response, 'Degree level created', degreeLevelDto(row), {}, 201);
  } catch (error) {
    if (error instanceof UniqueConstraintError) return uniqueConflict(response, constraintField(error));
    throw error;
  }
}

export async function updateDegreeLevel(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid degree level id', id.error.issues);
  const row = await DegreeLevel.findByPk(id.data);
  if (!row) return notFound(response, 'Degree level not found');
  const parsed = degreeLevelInput.partial().safeParse(request.body);
  if (!parsed.success || !Object.keys(parsed.data ?? {}).length) {
    return fail(response, 'Invalid degree level details', parsed.success ? [] : parsed.error.issues);
  }
  const merged = degreeLevelInput.safeParse({
    code: row.code,
    name: row.name,
    rank: row.rank,
    defaultDurationSemesters: row.defaultDurationSemesters,
    maxDurationSemesters: row.maxDurationSemesters,
    minCreditHours: row.minCreditHours,
    maxCreditHours: row.maxCreditHours,
    minGraduationCgpa: row.minGraduationCgpa,
    description: row.description,
    status: row.status === 'archived' ? 'inactive' : row.status,
    ...parsed.data,
  });
  if (!merged.success) return fail(response, 'Invalid degree level details', merged.error.issues);
  try {
    await row.update({
      ...parsed.data,
      code: merged.data.code,
      defaultDurationSemesters: merged.data.defaultDurationSemesters ?? null,
      maxDurationSemesters: merged.data.maxDurationSemesters ?? null,
      minCreditHours: merged.data.minCreditHours ?? null,
      maxCreditHours: merged.data.maxCreditHours ?? null,
      minGraduationCgpa: merged.data.minGraduationCgpa ?? null,
      description: merged.data.description ?? null,
      updatedBy: actorId(request),
    });
    await audit(actorId(request), 'DEGREE_LEVEL_UPDATED', 'DegreeLevel', row.id, parsed.data);
    ok(response, 'Degree level updated', degreeLevelDto(row, await Program.count({ where: { degreeLevelId: row.id } })));
  } catch (error) {
    if (error instanceof UniqueConstraintError) return uniqueConflict(response, constraintField(error));
    throw error;
  }
}

export async function archiveDegreeLevel(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid degree level id', id.error.issues);
  const row = await DegreeLevel.findByPk(id.data);
  if (!row) return notFound(response, 'Degree level not found');
  const activeProgramCount = await Program.count({ where: { degreeLevelId: row.id, isActive: true } });
  if (activeProgramCount > 0) {
    return conflict(response, `Cannot archive this degree level while ${activeProgramCount} active program(s) use it.`);
  }
  await row.update({ status: 'archived', updatedBy: actorId(request) });
  await audit(actorId(request), 'DEGREE_LEVEL_ARCHIVED', 'DegreeLevel', row.id, { activeProgramCount });
  ok(response, 'Degree level archived', degreeLevelDto(row, await Program.count({ where: { degreeLevelId: row.id } })));
}

export async function deleteDegreeLevel(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) return fail(response, 'Invalid degree level id', id.error.issues);
  const row = await DegreeLevel.findByPk(id.data);
  if (!row) return notFound(response, 'Degree level not found');
  const programCount = await Program.count({ where: { degreeLevelId: row.id } });
  if (programCount > 0) return conflict(response, `Cannot delete this degree level because ${programCount} program(s) use it. Archive it instead.`);
  await audit(actorId(request), 'DEGREE_LEVEL_DELETED', 'DegreeLevel', row.id, { code: row.code, name: row.name });
  await row.destroy();
  ok(response, 'Degree level deleted', { id: row.id });
}

export async function lookupDegreeLevels(_request: Request, response: Response): Promise<void> {
  const rows = await DegreeLevel.findAll({
    where: { status: 'active' },
    attributes: ['id', 'code', 'name', 'defaultDurationSemesters', 'maxDurationSemesters', 'minCreditHours', 'maxCreditHours', 'minGraduationCgpa'],
    order: [['rank', 'ASC'], ['name', 'ASC']],
  });
  ok(response, 'Degree levels retrieved', rows.map((row) => ({
    id: row.id,
    label: `${row.code} - ${row.name}`,
    defaultDurationSemesters: row.defaultDurationSemesters,
    maxDurationSemesters: row.maxDurationSemesters,
    minCreditHours: row.minCreditHours,
    maxCreditHours: row.maxCreditHours,
    minGraduationCgpa: row.minGraduationCgpa,
  })));
}
