import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import {
  AcademicUnit,
  AcademicYear,
  AdmissionSession,
  Course,
  Curriculum,
  CurriculumVersion,
  Degree,
  DegreeLevel,
  DegreeType,
  Department,
  Program,
  ProgramAdmissionSession,
  Semester,
  User,
} from '../../../../models/index.js';
import { resolveStructureRule } from '../../curriculum/services/courseOutline.js';
import { effectiveProgramMinimumCgpa, resolveProgramMinimumCgpa } from '../services/programMinimumCgpa.js';
import { listBooleanFilter, listMeta, parseListQuery } from '../../../../lib/listQuery.js';

const active = { isActive: true };
const unitType = z.enum(['FACULTY', 'SCHOOL', 'INSTITUTE', 'COLLEGE', 'CENTER', 'OTHER']);
const nullablePositiveId = z.union([z.null(), z.coerce.number().int().positive()]).optional();
const academicUnitSchema = z
  .object({
    code: z.string().trim().min(1).max(40),
    name: z.string().trim().min(2).max(180),
    shortName: z.string().trim().max(80).nullable().optional(),
    unitType,
    parentId: nullablePositiveId,
    description: z.string().trim().max(5000).nullable().optional(),
    headName: z.string().trim().max(150).nullable().optional(),
    headUserId: nullablePositiveId,
    contactEmail: z.string().email().max(190).nullable().optional(),
    contactPhone: z.string().trim().max(30).nullable().optional(),
    establishedOn: z.string().date().nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
const awardLevel = z.enum([
  'SHORT_COURSE',
  'CERTIFICATE',
  'DIPLOMA',
  'ASSOCIATE_DEGREE',
  'BACHELOR',
  'POST_GRADUATE_DIPLOMA',
  'MASTER',
  'MPHIL',
  'DOCTORATE',
]);
const degreeTypeSchema = z
  .object({
    code: z.string().trim().min(1).max(30),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(5000).nullable().optional(),
    level: z.string().trim().max(40).nullable().optional(),
    awardLevel: awardLevel.nullable().optional(),
    isDegreeGranting: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
const departmentFieldsSchema = z.object({
    name: z.string().trim().min(2).max(150),
    code: z.string().trim().min(1).max(30),
    shortName: z.string().trim().max(80).nullable().optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    headName: z.string().trim().max(150).nullable().optional(),
    establishedOn: z.string().date().nullable().optional(),
    headEmployeeId: nullablePositiveId,
    academicUnitId: z.coerce.number().int().positive().nullable().optional(),
    facultyId: z.coerce.number().int().positive().nullable().optional(),
    isActive: z.boolean().optional(),
  }).strict();
const departmentSchema = departmentFieldsSchema.superRefine((value, context) => {
  if (value.facultyId == null && value.academicUnitId == null) {
    context.addIssue({ code: 'custom', path: ['academicUnitId'], message: 'A faculty academic unit is required' });
  }
  if (value.facultyId != null && value.academicUnitId != null && value.facultyId !== value.academicUnitId) {
    context.addIssue({ code: 'custom', path: ['facultyId'], message: 'facultyId and academicUnitId must identify the same faculty' });
  }
});
const departmentUpdateSchema = departmentFieldsSchema.partial().superRefine((value, context) => {
  if (value.facultyId != null && value.academicUnitId != null && value.facultyId !== value.academicUnitId) {
    context.addIssue({ code: 'custom', path: ['facultyId'], message: 'facultyId and academicUnitId must identify the same faculty' });
  }
});
const degreeDuration = z
  .preprocess(
    (value) => (typeof value === 'string' ? value.trim().replace(/\s*years?\s*$/i, '') : value),
    z
      .string()
      .regex(/^\d+(?:\.\d+)?$/, 'Typical duration must be a positive number of years')
      .refine((value) => Number(value) > 0, 'Typical duration must be greater than zero')
  )
  .nullable()
  .optional();
const degreeSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    abbreviation: z.string().trim().min(1).max(20),
    description: z.string().trim().max(5000).nullable().optional(),
    typicalDuration: degreeDuration,
    degreeTypeId: z.coerce.number().int().positive().nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
const nullableCount = (max: number) =>
  z.coerce.number().int().min(0).max(max).nullable().optional();
const programSchema = z
  .object({
    departmentId: z.coerce.number().int().positive(),
    facultyId: z.coerce.number().int().positive().nullable().optional(),
    degreeId: z.coerce.number().int().positive(),
    minGraduationCgpa: z.coerce.number().min(0).max(4).multipleOf(0.01).nullable().optional(),
    name: z.string().trim().min(2).max(150),
    code: z.string().trim().min(2).max(10).regex(/^[A-Z0-9-]+$/, 'Use uppercase letters, digits, or hyphens'),
    shortName: z.string().trim().max(60).optional(),
    hecCode: z.string().trim().max(80).optional(),
    academicLevel: z.string().trim().max(40).optional(),
    studyMode: z.enum(['Regular', 'Morning', 'Evening', 'Weekend', 'Distance Learning', 'Online']).optional(),
    minimumPercentage: z.coerce.number().min(0).max(100).optional(),
    allowedShifts: z.array(z.enum(['Morning', 'Evening', 'Weekend'])).max(3)
      .refine((shifts) => new Set(shifts).size === shifts.length, 'Admission shifts must be unique')
      .optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    duration: z.string().trim().max(50).nullable().optional(),
    creditHours: z.coerce.number().int().nonnegative().nullable().optional(),
    totalSemesters: nullableCount(60),
    minimumSemesters: nullableCount(60),
    maximumSemesters: nullableCount(60),
    durationValue: z.coerce.number().positive().max(10000).nullable().optional(),
    durationUnit: z.enum(['YEARS', 'SEMESTERS', 'MONTHS', 'WEEKS', 'HOURS']).nullable().optional(),
    totalContactHours: nullableCount(100000),
    approvedIntakeCapacity: nullableCount(100000),
    defaultSectionCapacity: nullableCount(100000),
    isCreditBearing: z.boolean().optional(),
    entryRequirement: z.string().trim().max(255).nullable().optional(),
    accreditationBody: z.string().trim().max(80).nullable().optional(),
    programmeStatus: z.enum(['PLANNED', 'ACTIVE', 'SUSPENDED', 'PHASED_OUT', 'CLOSED']).optional(),
    deliveryMode: z.enum(['ON_CAMPUS', 'ONLINE', 'HYBRID']).optional(),
    isPublic: z.boolean().optional(),
    intakeTerms: z
      .array(z.enum(['FALL', 'SPRING', 'SUMMER']))
      .max(3)
      .refine((terms) => new Set(terms).size === terms.length, 'Intake terms must be unique')
      .nullable()
      .optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
/** Internal consistency of the structured programme fields. */
function programProblem(data: {
  totalSemesters?: number | null;
  minimumSemesters?: number | null;
  maximumSemesters?: number | null;
  creditHours?: number | null;
  isCreditBearing?: boolean;
  durationValue?: number | null;
  durationUnit?: string | null;
}): string | null {
  if (
    data.minimumSemesters != null &&
    data.maximumSemesters != null &&
    data.minimumSemesters > data.maximumSemesters
  )
    return 'Minimum semesters cannot exceed maximum semesters';
  if (
    data.totalSemesters != null &&
    data.minimumSemesters != null &&
    data.totalSemesters < data.minimumSemesters
  )
    return 'Total semesters cannot be below the minimum semesters';
  if (
    data.totalSemesters != null &&
    data.maximumSemesters != null &&
    data.totalSemesters > data.maximumSemesters
  )
    return 'Total semesters cannot exceed the maximum semesters';
  if (data.isCreditBearing === false && data.creditHours)
    return 'A non-credit programme cannot declare credit hours';
  if ((data.durationValue == null) !== (data.durationUnit == null))
    return 'Duration needs both a value and a unit';
  return null;
}
async function resolveDegreeLevel(degree: Degree): Promise<DegreeLevel | null> {
  const degreeType = degree.degreeTypeId ? await DegreeType.findByPk(degree.degreeTypeId) : null;
  const typeCodes: Record<string, string> = { BS: 'BS', BS4: 'BS', BS5: 'BS', ADP: 'ADP', MS: 'MS', MPHIL: 'MPHIL', PHD: 'PHD' };
  const awardLevels: Record<string, string> = {
    SHORT_COURSE: 'CERT',
    CERTIFICATE: 'CERT',
    DIPLOMA: 'DIP',
    ASSOCIATE_DEGREE: 'ADP',
    BACHELOR: 'BS',
    POST_GRADUATE_DIPLOMA: 'DIP',
    MASTER: 'MS',
    MPHIL: 'MPHIL',
    DOCTORATE: 'PHD',
  };
  const abbreviation = degree.abbreviation.toUpperCase();
  const code = (degreeType && (typeCodes[degreeType.code.toUpperCase()] ?? (degreeType.awardLevel ? awardLevels[degreeType.awardLevel] : undefined)))
    ?? typeCodes[abbreviation]
    ?? (['BS', 'BS4', 'BS5', 'BBA', 'BA', 'BSC'].includes(abbreviation) ? 'BS' : undefined)
    ?? (['MS', 'MSC', 'MA', 'MBA'].includes(abbreviation) ? 'MS' : undefined)
    ?? typeCodes[abbreviation];
  if (!code) return null;
  return DegreeLevel.findOne({ where: { code, status: 'active' } });
}
/** Non-blocking comparison of the programme against the HEC structure rule of its degree type. */
async function programWarnings(program: Program): Promise<string[]> {
  const rule = await resolveStructureRule(program);
  if (!rule) return [];
  const notes: string[] = [];
  if (
    program.totalSemesters != null &&
    rule.minimumRegularSemesters != null &&
    program.totalSemesters < rule.minimumRegularSemesters
  )
    notes.push(
      `${rule.code}: at least ${rule.minimumRegularSemesters} semesters expected, programme declares ${program.totalSemesters}`
    );
  if (
    program.totalSemesters != null &&
    rule.maximumRegularSemesters != null &&
    program.totalSemesters > rule.maximumRegularSemesters
  )
    notes.push(
      `${rule.code}: at most ${rule.maximumRegularSemesters} semesters expected, programme declares ${program.totalSemesters}`
    );
  if (
    program.creditHours != null &&
    rule.minimumCreditHours != null &&
    program.creditHours < rule.minimumCreditHours
  )
    notes.push(
      `${rule.code}: at least ${rule.minimumCreditHours} credit hours expected, programme declares ${program.creditHours}`
    );
  if (
    program.creditHours != null &&
    rule.maximumCreditHours != null &&
    program.creditHours > rule.maximumCreditHours
  )
    notes.push(
      `${rule.code}: at most ${rule.maximumCreditHours} credit hours expected, programme declares ${program.creditHours}`
    );
  return notes;
}
const documentRequirementSchema = z
  .object({
    documentType: z.enum([
      'PHOTOGRAPH',
      'SIGNATURE',
      'CNIC',
      'GUARDIAN_CNIC',
      'MATRIC_CERTIFICATE',
      'MATRIC_TRANSCRIPT',
      'INTERMEDIATE_CERTIFICATE',
      'INTERMEDIATE_TRANSCRIPT',
      'PREVIOUS_DEGREE',
      'ADDITIONAL',
    ]),
    required: z.boolean(),
  })
  .strict();
const programSessionSchema = z
  .object({
    paymentTiming: z.enum(['BEFORE_SUBMISSION', 'AFTER_SUBMISSION']).default('AFTER_SUBMISSION'),
    applicationFee: z.coerce.number().finite().min(0),
    availableSeats: z.coerce.number().int().min(0),
    minimumPercentage: z.coerce.number().min(0).max(100).nullable().optional(),
    eligibilityDescription: z.string().trim().max(5000).nullable().optional(),
    requiredQualifications: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
    requiredDocuments: z.array(documentRequirementSchema).max(20).optional(),
    curriculumVersionId: z.coerce.number().int().positive().nullable().optional(),
    isAvailable: z.boolean().optional(),
  })
  .strict();
const sessionSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    academicYear: z.string().trim().min(1).max(20),
    sessionType: z.enum(['SPRING', 'FALL', 'SUMMER', 'OTHER']),
    applicationStartDate: z.string().date(),
    applicationEndDate: z.string().date(),
    academicYearId: z.coerce.number().int().positive().nullable().optional(),
    intakeSemesterId: z.coerce.number().int().positive().nullable().optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    status: z.enum(['DRAFT', 'UPCOMING', 'OPEN', 'CLOSED', 'ARCHIVED']),
    isActive: z.boolean(),
  })
  .strict();
export async function publicDepartments(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({}).strict(),
  });
  const result = await Department.findAndCountAll({
    where: { ...active, ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { description: { [Op.like]: `%${query.q}%` } }] } : {}) },
    include: [
      { model: AcademicUnit, as: 'academicUnit', required: false, where: active, attributes: ['id', 'code', 'name', 'shortName'] },
      { model: Program, as: 'programs', required: true, attributes: ['id'], where: { ...active, isPublic: true, programmeStatus: 'ACTIVE' } },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Departments retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function publicFaculties(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({}).strict(),
  });
  const result = await AcademicUnit.findAndCountAll({
    where: {
      ...active,
      unitType: 'FACULTY',
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { shortName: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [{
      model: Department,
      as: 'departments',
      where: active,
      required: true,
      attributes: ['id'],
      include: [{ model: Program, as: 'programs', where: { ...active, isPublic: true, programmeStatus: 'ACTIVE' }, required: true, attributes: ['id'] }],
    }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({
    success: true,
    message: 'Faculties retrieved',
    data: result.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      shortName: row.shortName,
      description: row.description,
      departmentsCount: ((row.get('departments') as Array<{ id: number }> | undefined) ?? []).length,
    })),
    meta: listMeta(query, result.count),
  });
}
export async function publicDegrees(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['abbreviation', 'name', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({}).strict(),
  });
  const result = await Degree.findAndCountAll({
    where: { ...active, ...(query.q ? { [Op.or]: [{ abbreviation: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }] } : {}) },
    include: [
      { model: DegreeType, as: 'degreeType', required: false, where: active, attributes: ['id', 'code', 'name', 'awardLevel'] },
      { model: Program, as: 'programs', required: true, attributes: ['id'], where: { ...active, isPublic: true, programmeStatus: 'ACTIVE' } },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Degrees retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function publicPrograms(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'academicLevel', 'duration', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({}).strict(),
  });
  const result = await Program.findAndCountAll({
    attributes: ['id', 'code', 'name', 'shortName', 'academicLevel', 'description', 'duration', 'durationValue', 'durationUnit', 'creditHours', 'totalSemesters', 'entryRequirement'],
    where: {
      ...active,
      isPublic: true,
      programmeStatus: 'ACTIVE',
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { description: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [
      {
        model: Department,
        as: 'department',
        attributes: ['id', 'code', 'name', 'shortName'],
        where: active,
        include: [{ model: AcademicUnit, as: 'academicUnit', required: false, where: active, attributes: ['id', 'code', 'name', 'shortName'] }],
      },
      {
        model: Degree,
        as: 'degree',
        attributes: ['id', 'name', 'abbreviation', 'typicalDuration'],
        where: active,
        include: [{ model: DegreeType, as: 'degreeType', required: false, where: active, attributes: ['id', 'code', 'name', 'awardLevel'] }],
      },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Programs retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function publicSessions(_request: Request, response: Response): Promise<void> {
  response.json({
    success: true,
    message: 'Admission sessions retrieved',
    data: await AdmissionSession.findAll({
      where: { ...active, status: ['UPCOMING', 'OPEN'] },
      include: [{
        model: ProgramAdmissionSession,
        as: 'programs',
        where: { isAvailable: true },
        required: true,
        attributes: ['id'],
        include: [{ model: Program, as: 'program', where: { ...active, isPublic: true, programmeStatus: 'ACTIVE' }, required: true, attributes: ['id'] }],
      }],
      order: [['applicationStartDate', 'ASC']],
    }),
  });
}
export async function publicSessionPrograms(request: Request, response: Response): Promise<void> {
  const rows = await ProgramAdmissionSession.findAll({
    where: { admissionSessionId: request.params.id, isAvailable: true },
    include: [
      {
        model: Program,
        as: 'program',
        where: { ...active, isPublic: true, programmeStatus: 'ACTIVE' },
        include: [
          { model: Department, as: 'department', where: active },
          { model: Degree, as: 'degree', where: active },
        ],
      },
    ],
  });
  response.json({ success: true, message: 'Session programs retrieved', data: rows });
}

const adminId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const pathId = (request: Request): string | undefined =>
  typeof request.params.id === 'string' ? request.params.id : undefined;
function invalid(response: Response, message: string, issues: unknown = []): void {
  response.status(400).json({ success: false, message, errors: issues });
}
async function ensureUser(id: number | null | undefined): Promise<void> {
  if (id !== null && id !== undefined && !(await User.findByPk(id)))
    throw Object.assign(new Error('Head user not found'), { status: 404 });
}
async function ensureParent(id: number, parentId: number | null | undefined): Promise<void> {
  if (parentId == null) return;
  if (id === parentId)
    throw Object.assign(new Error('An academic unit cannot be its own parent'), { status: 400 });
  const parent = await AcademicUnit.findByPk(parentId);
  if (!parent) throw Object.assign(new Error('Parent academic unit not found'), { status: 404 });
  if (!parent.isActive)
    throw Object.assign(new Error('Parent academic unit must be active'), { status: 400 });
  const visited = new Set<number>();
  let current: AcademicUnit | null = parent;
  while (current?.parentId != null) {
    if (visited.has(current.id) || current.id === id)
      throw Object.assign(new Error('Academic unit hierarchy would create a cycle'), {
        status: 400,
      });
    visited.add(current.id);
    current = await AcademicUnit.findByPk(current.parentId);
  }
}
export async function adminAcademicUnits(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'unitType', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({ unitType, parentId: z.coerce.number().int().positive().optional(), isActive: listBooleanFilter.optional() }).strict(),
  });
  const result = await AcademicUnit.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { shortName: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [
      { model: AcademicUnit, as: 'parent', required: false },
      { model: Department, as: 'departments', required: false },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Academic units retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function getAcademicUnit(request: Request, response: Response): Promise<void> {
  const row = await AcademicUnit.findByPk(pathId(request), {
    include: [
      { model: AcademicUnit, as: 'parent', required: false },
      { model: AcademicUnit, as: 'children', required: false },
      { model: Department, as: 'departments', required: false },
    ],
  });
  if (!row) {
    response.status(404).json({ success: false, message: 'Academic unit not found', errors: [] });
    return;
  }
  response.json({ success: true, message: 'Academic unit retrieved', data: row });
}
export async function createAcademicUnit(request: Request, response: Response): Promise<void> {
  const parsed = academicUnitSchema.safeParse(request.body);
  if (!parsed.success)
    return invalid(response, 'Invalid academic unit details', parsed.error.issues);
  await ensureParent(0, parsed.data.parentId);
  await ensureUser(parsed.data.headUserId);
  const row = await AcademicUnit.create({
    ...parsed.data,
    createdBy: adminId(request),
    updatedBy: adminId(request),
  });
  response.status(201).json({ success: true, message: 'Academic unit created', data: row });
}
export async function updateAcademicUnit(request: Request, response: Response): Promise<void> {
  const row = await AcademicUnit.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Academic unit not found', errors: [] });
    return;
  }
  const parsed = academicUnitSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0)
    return invalid(
      response,
      'Invalid academic unit details',
      parsed.success ? [] : parsed.error.issues
    );
  await ensureParent(
    row.id,
    parsed.data.parentId === undefined ? row.parentId : parsed.data.parentId
  );
  await ensureUser(parsed.data.headUserId === undefined ? row.headUserId : parsed.data.headUserId);
  const nextIsActive = parsed.data.isActive === undefined ? row.isActive : parsed.data.isActive;
  if (!nextIsActive && row.unitType === 'FACULTY') {
    const activeDepartmentCount = await Department.count({
      where: { academicUnitId: row.id, isActive: true },
    });
    if (activeDepartmentCount > 0) {
      return invalid(
        response,
        'Faculty cannot be deactivated while active departments still belong to it',
        [{ code: 'custom', path: ['isActive'], message: `${activeDepartmentCount} active department(s) use this faculty` }],
      );
    }
  }
  await row.update({ ...parsed.data, updatedBy: adminId(request) });
  response.json({ success: true, message: 'Academic unit updated', data: row });
}
export async function deleteAcademicUnit(request: Request, response: Response): Promise<void> {
  const row = await AcademicUnit.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Academic unit not found', errors: [] });
    return;
  }
  if (await AcademicUnit.count({ where: { parentId: row.id } })) {
    response.status(409).json({ success: false, message: 'Academic unit has child units and cannot be deleted', errors: [] });
    return;
  }
  const departments = await Department.findAll({ where: { academicUnitId: row.id }, attributes: ['id'], raw: true });
  const departmentIds = departments.map((department) => department.id);
  if (departmentIds.length) {
    response.status(409).json({ success: false, message: 'Academic unit has departments and cannot be deleted', errors: [] });
    return;
  }
  await row.destroy();
  response.json({ success: true, message: 'Academic unit deleted', data: { id: row.id } });
}
export async function adminDegreeTypes(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'awardLevel', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({ awardLevel: awardLevel.optional(), isActive: listBooleanFilter.optional(), isDegreeGranting: listBooleanFilter.optional() }).strict(),
  });
  const result = await DegreeType.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { level: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [{ model: Degree, as: 'degrees', required: false }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Degree types retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function createDegreeType(request: Request, response: Response): Promise<void> {
  const parsed = degreeTypeSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid degree type details', parsed.error.issues);
  const row = await DegreeType.create({
    ...parsed.data,
    createdBy: adminId(request),
    updatedBy: adminId(request),
  });
  response.status(201).json({ success: true, message: 'Degree type created', data: row });
}
export async function updateDegreeType(request: Request, response: Response): Promise<void> {
  const row = await DegreeType.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Degree type not found', errors: [] });
    return;
  }
  const parsed = degreeTypeSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0)
    return invalid(
      response,
      'Invalid degree type details',
      parsed.success ? [] : parsed.error.issues
    );
  await row.update({ ...parsed.data, updatedBy: adminId(request) });
  response.json({ success: true, message: 'Degree type updated', data: row });
}
export async function createDepartment(request: Request, response: Response): Promise<void> {
  const parsed = departmentSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid department details', parsed.error.issues);
  const academicUnitId = parsed.data.facultyId ?? parsed.data.academicUnitId;
  if (academicUnitId == null) return invalid(response, 'A faculty academic unit is required', [{ code: 'custom', path: ['academicUnitId'], message: 'A faculty academic unit is required' }]);
  if (parsed.data.facultyId != null && parsed.data.academicUnitId != null && parsed.data.facultyId !== parsed.data.academicUnitId) return invalid(response, 'facultyId and academicUnitId must identify the same faculty');
  if (!(await AcademicUnit.findOne({ where: { id: academicUnitId, unitType: 'FACULTY', ...active } })))
    return invalid(response, 'Academic unit not found or inactive');
  const { facultyId: _facultyId, ...departmentData } = parsed.data;
  void _facultyId;
  const row = await Department.create({ ...departmentData, academicUnitId });
  response.status(201).json({ success: true, message: 'Department created', data: row });
}
export async function createDegree(request: Request, response: Response): Promise<void> {
  const parsed = degreeSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid degree details', parsed.error.issues);
  if (await Degree.findOne({ where: { abbreviation: parsed.data.abbreviation } })) {
    response.status(409).json({ success: false, message: 'A degree with this abbreviation already exists', errors: [] });
    return;
  }
  if (
    parsed.data.degreeTypeId &&
    !(await DegreeType.findOne({ where: { id: parsed.data.degreeTypeId, ...active } }))
  )
    return invalid(response, 'Degree type not found or inactive');
  const row = await Degree.create(parsed.data);
  response.status(201).json({ success: true, message: 'Degree created', data: row });
}
export async function createProgram(request: Request, response: Response): Promise<void> {
  const parsed = programSchema.safeParse(request.body);
  if (!parsed.success) return invalid(response, 'Invalid program details', parsed.error.issues);
  const department = await Department.findOne({ where: { id: parsed.data.departmentId, isActive: true } });
  const degree = await Degree.findByPk(parsed.data.degreeId);
  if (!department || !degree)
    return invalid(response, 'Program department and degree must exist');
  const degreeLevel = await resolveDegreeLevel(degree);
  if (!degreeLevel) return invalid(response, 'The program degree must map to an active degree level');
  let minGraduationCgpa: number | null;
  try {
    minGraduationCgpa = resolveProgramMinimumCgpa(degreeLevel, parsed.data.minGraduationCgpa);
  } catch (error) {
    return invalid(response, error instanceof Error ? error.message : 'Invalid minimum CGPA', [{
      code: 'custom',
      path: ['minGraduationCgpa'],
      message: error instanceof Error ? error.message : 'Invalid minimum CGPA',
    }]);
  }
  if (parsed.data.facultyId != null && department.academicUnitId !== parsed.data.facultyId) return invalid(response, 'The selected department does not belong to the selected faculty');
  const consistency = programProblem(parsed.data);
  if (consistency) return invalid(response, consistency);
  const { facultyId: _facultyId, ...programData } = parsed.data;
  void _facultyId;
  const durationSemesters = Math.max(1, parsed.data.totalSemesters ?? degreeLevel.defaultDurationSemesters ?? 1);
  const maxDurationSemesters = Math.max(durationSemesters, parsed.data.maximumSemesters ?? degreeLevel.maxDurationSemesters ?? durationSemesters);
  const totalCreditHours = Math.max(1, parsed.data.creditHours ?? degreeLevel.minCreditHours ?? 1);
  const row = await Program.create({
    ...programData,
    shortName: programData.shortName?.slice(0, 60) || programData.name.slice(0, 60),
    degreeLevelId: degreeLevel.id,
    minGraduationCgpa,
    launchedOn: null,
    durationSemesters,
    maxDurationSemesters,
    totalCreditHours,
    totalSemesters: parsed.data.totalSemesters ?? durationSemesters,
    maximumSemesters: parsed.data.maximumSemesters ?? maxDurationSemesters,
    creditHours: parsed.data.creditHours ?? totalCreditHours,
    createdBy: adminId(request),
    updatedBy: adminId(request),
  });
  response.status(201).json({
    success: true,
    message: 'Program created',
    data: row,
    warnings: await programWarnings(row),
  });
}
/** Links an admission session to a structured academic year / intake semester and keeps them consistent. */
async function sessionLinkProblem(data: {
  academicYearId?: number | null;
  intakeSemesterId?: number | null;
  sessionType?: string;
}): Promise<{ problem: string | null; academicYearId?: number | null }> {
  let academicYearId = data.academicYearId;
  if (data.intakeSemesterId) {
    const semester = await Semester.findByPk(data.intakeSemesterId);
    if (!semester) return { problem: 'Intake semester not found' };
    if (academicYearId && semester.academicYearId !== academicYearId)
      return { problem: 'The intake semester does not belong to the selected academic year' };
    academicYearId = semester.academicYearId;
    if (
      semester.season &&
      data.sessionType &&
      data.sessionType !== 'OTHER' &&
      semester.season !== data.sessionType
    )
      return {
        problem: `A ${data.sessionType} admission session cannot feed a ${semester.season} semester`,
      };
  }
  if (academicYearId && !(await AcademicYear.findByPk(academicYearId)))
    return { problem: 'Academic year not found' };
  return { problem: null, academicYearId };
}
/** A programme offered in an admission session must use a curriculum version of that programme, and its intake term must be one the programme accepts. */
async function sessionProgramProblem(
  programId: number,
  sessionId: number,
  curriculumVersionId: number | null | undefined
): Promise<string | null> {
  const program = await Program.findByPk(programId);
  if (!program) return 'Programme not found';
  const session = await AdmissionSession.findByPk(sessionId);
  if (!session) return 'Admission session not found';
  const sessionSeason = session.sessionType === 'OTHER' ? null : session.sessionType;
  if (sessionSeason && program.intakeTerms?.length && !program.intakeTerms.includes(sessionSeason))
    return `${program.code} accepts intakes in ${program.intakeTerms.join(', ')} only`;
  if (curriculumVersionId) {
    const version = await CurriculumVersion.findByPk(curriculumVersionId, {
      include: [{ model: Curriculum, as: 'curriculum' }],
    });
    if (!version || (version.get('curriculum') as Curriculum).programId !== programId)
      return 'Curriculum version does not belong to this programme';
    if (!['APPROVED', 'PUBLISHED'].includes(version.status))
      return 'An admission offering needs an approved or published curriculum version';
  }
  return null;
}
export async function createSession(request: Request, response: Response): Promise<void> {
  const parsed = sessionSchema.safeParse(request.body);
  if (
    !parsed.success ||
    (parsed.success && parsed.data.applicationStartDate > parsed.data.applicationEndDate)
  ) {
    response.status(400).json({
      success: false,
      message: 'Invalid admission session details',
      errors: parsed.success ? [] : parsed.error.issues,
    });
    return;
  }
  const link = await sessionLinkProblem(parsed.data);
  if (link.problem) {
    response.status(400).json({ success: false, message: link.problem, errors: [] });
    return;
  }
  const row = await AdmissionSession.create({
    ...parsed.data,
    academicYearId: link.academicYearId ?? null,
  });
  response.status(201).json({ success: true, message: 'Admission session created', data: row });
}
export async function createSessionProgram(request: Request, response: Response): Promise<void> {
  const parsed = programSessionSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      success: false,
      message: 'Invalid programme admission configuration',
      errors: parsed.error.issues,
    });
    return;
  }
  const programId = Number(request.params.programId);
  const sessionId = Number(request.params.sessionId);
  const offeringProblem = await sessionProgramProblem(
    programId,
    sessionId,
    parsed.data.curriculumVersionId
  );
  if (offeringProblem) {
    response.status(400).json({ success: false, message: offeringProblem, errors: [] });
    return;
  }
  const row = await ProgramAdmissionSession.create({
    ...parsed.data,
    requiredQualifications: parsed.data.requiredQualifications ?? [],
    requiredDocuments: parsed.data.requiredDocuments ?? [],
    admissionSessionId: request.params.sessionId,
    programId: request.params.programId,
  });
  response
    .status(201)
    .json({ success: true, message: 'Program-session configuration created', data: row });
}

export async function adminDepartments(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'shortName', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({ academicUnitId: z.coerce.number().int().positive().optional(), isActive: listBooleanFilter.optional(), active: listBooleanFilter.optional() }).strict(),
  });
  const { active: activeFilter, ...filters } = query.filters;
  const result = await Department.findAndCountAll({
    where: {
      ...filters,
      ...(activeFilter !== undefined ? { isActive: activeFilter } : {}),
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { shortName: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [{ model: AcademicUnit, as: 'academicUnit', required: false }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  response.json({ success: true, message: 'Departments retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function adminDegrees(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['abbreviation', 'name', 'typicalDuration', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({ degreeTypeId: z.coerce.number().int().positive().optional(), isActive: listBooleanFilter.optional() }).strict(),
  });
  const result = await Degree.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ abbreviation: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { typicalDuration: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [{ model: DegreeType, as: 'degreeType', required: false }],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
  });
  response.json({ success: true, message: 'Degrees retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function adminPrograms(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['code', 'name', 'programmeStatus', 'creditHours', 'createdAt'],
    defaultSort: [['name', 'ASC']],
    filters: z.object({
      departmentId: z.coerce.number().int().positive().optional(),
      degreeId: z.coerce.number().int().positive().optional(),
      programmeStatus: z.enum(['PLANNED', 'ACTIVE', 'SUSPENDED', 'PHASED_OUT', 'CLOSED']).optional(),
      isActive: listBooleanFilter.optional(),
      isPublic: listBooleanFilter.optional(),
    }).strict(),
  });
  const result = await Program.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ code: { [Op.like]: `%${query.q}%` } }, { name: { [Op.like]: `%${query.q}%` } }, { hecCode: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [
      {
        model: Department,
        as: 'department',
        include: [{ model: AcademicUnit, as: 'academicUnit', required: false }],
      },
      {
        model: Degree,
        as: 'degree',
        include: [{ model: DegreeType, as: 'degreeType', required: false }],
      },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Programs retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function adminSessions(request: Request, response: Response): Promise<void> {
  const query = parseListQuery(request, {
    sortFields: ['name', 'academicYear', 'sessionType', 'status', 'applicationStartDate', 'applicationEndDate', 'createdAt'],
    defaultSort: [['applicationStartDate', 'DESC']],
    filters: z.object({
      academicYearId: z.coerce.number().int().positive().optional(),
      sessionType: z.enum(['SPRING', 'FALL', 'SUMMER', 'OTHER']).optional(),
      status: z.enum(['DRAFT', 'UPCOMING', 'OPEN', 'CLOSED', 'ARCHIVED']).optional(),
      isActive: listBooleanFilter.optional(),
    }).strict(),
  });
  const result = await AdmissionSession.findAndCountAll({
    where: {
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ name: { [Op.like]: `%${query.q}%` } }, { academicYear: { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [
      {
        model: ProgramAdmissionSession,
        as: 'programs',
        include: [
          {
            model: Program,
            as: 'program',
            include: [
              { model: Department, as: 'department' },
              { model: Degree, as: 'degree' },
            ],
          },
          { model: CurriculumVersion, as: 'curriculumVersion' },
        ],
      },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Admission sessions retrieved', data: result.rows, meta: listMeta(query, result.count) });
}
export async function adminSessionPrograms(request: Request, response: Response): Promise<void> {
  const sessionId = Number(request.params.sessionId);
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
    response.status(400).json({ success: false, message: 'Invalid admission session', errors: [] });
    return;
  }
  const session = await AdmissionSession.findByPk(sessionId);
  if (!session) {
    response
      .status(404)
      .json({ success: false, message: 'Admission session not found', errors: [] });
    return;
  }
  const query = parseListQuery(request, {
    sortFields: ['id', 'programId', 'applicationFee', 'availableSeats', 'isAvailable'],
    defaultSort: [['id', 'ASC']],
    filters: z.object({
      programId: z.coerce.number().int().positive().optional(),
      isAvailable: listBooleanFilter.optional(),
    }).strict(),
  });
  const offerings = await ProgramAdmissionSession.findAndCountAll({
    where: {
      admissionSessionId: sessionId,
      ...query.filters,
      ...(query.q ? { [Op.or]: [{ '$program.code$': { [Op.like]: `%${query.q}%` } }, { '$program.name$': { [Op.like]: `%${query.q}%` } }] } : {}),
    },
    include: [
      {
        model: Program,
        as: 'program',
        include: [
          { model: Department, as: 'department' },
          { model: Degree, as: 'degree' },
        ],
      },
      { model: CurriculumVersion, as: 'curriculumVersion' },
    ],
    order: query.order,
    limit: query.pageSize,
    offset: query.offset,
    distinct: true,
  });
  response.json({ success: true, message: 'Session programmes retrieved', data: offerings.rows, meta: listMeta(query, offerings.count) });
}
export async function updateDepartment(request: Request, response: Response): Promise<void> {
  const row = await Department.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Department not found', errors: [] });
    return;
  }
  const parsed = departmentUpdateSchema.safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0)
    return invalid(
      response,
      'Invalid department details',
      parsed.success ? [] : parsed.error.issues
    );
  const academicUnitId = parsed.data.facultyId !== undefined
    ? parsed.data.facultyId
    : parsed.data.academicUnitId !== undefined
      ? parsed.data.academicUnitId
      : row.academicUnitId;
  if (academicUnitId == null) return invalid(response, 'A faculty academic unit is required', [{ code: 'custom', path: ['academicUnitId'], message: 'A faculty academic unit is required' }]);
  if (parsed.data.facultyId != null && parsed.data.academicUnitId != null && parsed.data.facultyId !== parsed.data.academicUnitId)
    return invalid(response, 'facultyId and academicUnitId must identify the same faculty');
  if (
    academicUnitId &&
    !(await AcademicUnit.findOne({ where: { id: academicUnitId, unitType: 'FACULTY', ...active } }))
  )
    return invalid(response, 'Academic unit not found or inactive');
  const { facultyId: _facultyId, ...departmentData } = parsed.data;
  void _facultyId;
  await row.update({ ...departmentData, ...(academicUnitId !== undefined ? { academicUnitId } : {}) });
  response.json({ success: true, message: 'Department updated', data: row });
}
export async function deleteDepartment(request: Request, response: Response): Promise<void> {
  const row = await Department.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Department not found', errors: [] });
    return;
  }
  const [programmeCount, courseCount] = await Promise.all([
    Program.count({ where: { departmentId: row.id } }),
    Course.count({ where: { departmentId: row.id } }),
  ]);
  if (programmeCount || courseCount) {
    response.status(409).json({
      success: false,
      message: `Department is in use by ${programmeCount} programme(s) and ${courseCount} course(s); deactivate it instead.`,
      errors: [],
    });
    return;
  }
  await row.destroy();
  response.json({ success: true, message: 'Department deleted', data: { id: row.id } });
}
export async function updateDegree(request: Request, response: Response): Promise<void> {
  const row = await Degree.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Degree not found', errors: [] });
    return;
  }
  const parsed = degreeSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0)
    return invalid(response, 'Invalid degree details', parsed.success ? [] : parsed.error.issues);
  if (parsed.data.abbreviation) {
    const duplicate = await Degree.findOne({ where: { abbreviation: parsed.data.abbreviation } });
    if (duplicate && duplicate.id !== row.id) {
      response.status(409).json({ success: false, message: 'A degree with this abbreviation already exists', errors: [] });
      return;
    }
  }
  if (
    parsed.data.degreeTypeId &&
    !(await DegreeType.findOne({ where: { id: parsed.data.degreeTypeId, ...active } }))
  )
    return invalid(response, 'Degree type not found or inactive');
  await row.update(parsed.data);
  response.json({ success: true, message: 'Degree updated', data: row });
}
export async function updateProgram(request: Request, response: Response): Promise<void> {
  const row = await Program.findByPk(pathId(request));
  if (!row) {
    response.status(404).json({ success: false, message: 'Program not found', errors: [] });
    return;
  }
  const parsed = programSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0)
    return invalid(response, 'Invalid program details', parsed.success ? [] : parsed.error.issues);
  const departmentId = parsed.data.departmentId ?? row.departmentId;
  const degreeId = parsed.data.degreeId ?? row.degreeId;
  const [departmentIsActive, degree] = await Promise.all([
    Department.findOne({ where: { id: departmentId, isActive: true } }),
    degreeId ? Degree.findByPk(degreeId) : Promise.resolve(null),
  ]);
  if (!departmentIsActive || !degree)
    return invalid(response, 'Program department and degree must exist');
  const degreeLevel = await resolveDegreeLevel(degree);
  if (!degreeLevel) return invalid(response, 'The program degree must map to an active degree level');
  let minGraduationCgpa: number | null;
  try {
    const degreeChanged = degreeLevel.id !== row.degreeLevelId;
    const ruleChanged = parsed.data.minGraduationCgpa !== undefined || degreeChanged;
    if (ruleChanged) {
      const override = parsed.data.minGraduationCgpa !== undefined ? parsed.data.minGraduationCgpa : null;
      minGraduationCgpa = resolveProgramMinimumCgpa(degreeLevel, override);
    } else {
      minGraduationCgpa = effectiveProgramMinimumCgpa(row.minGraduationCgpa, degreeLevel.minGraduationCgpa);
    }
  } catch (error) {
    return invalid(response, error instanceof Error ? error.message : 'Invalid minimum CGPA', [{
      code: 'custom',
      path: ['minGraduationCgpa'],
      message: error instanceof Error ? error.message : 'Invalid minimum CGPA',
    }]);
  }
  const department = await Department.findByPk(departmentId);
  if (parsed.data.facultyId != null && department?.academicUnitId !== parsed.data.facultyId) return invalid(response, 'The selected department does not belong to the selected faculty');
  const consistency = programProblem({
    totalSemesters: row.totalSemesters,
    minimumSemesters: row.minimumSemesters,
    maximumSemesters: row.maximumSemesters,
    creditHours: row.creditHours,
    isCreditBearing: row.isCreditBearing,
    durationValue: row.durationValue,
    durationUnit: row.durationUnit,
    ...parsed.data,
  });
  if (consistency) return invalid(response, consistency);
  const { facultyId: _facultyId, ...programData } = parsed.data;
  void _facultyId;
  const durationSemesters = Math.max(1, parsed.data.totalSemesters ?? row.totalSemesters ?? row.durationSemesters ?? 1);
  const maxDurationSemesters = Math.max(durationSemesters, parsed.data.maximumSemesters ?? row.maximumSemesters ?? row.maxDurationSemesters ?? durationSemesters);
  const totalCreditHours = Math.max(1, parsed.data.creditHours ?? row.creditHours ?? row.totalCreditHours ?? degreeLevel.minCreditHours ?? 1);
  await row.update({
    ...programData,
    degreeLevelId: degreeLevel.id,
    minGraduationCgpa,
    durationSemesters,
    maxDurationSemesters,
    totalCreditHours,
    totalSemesters: parsed.data.totalSemesters ?? row.totalSemesters ?? durationSemesters,
    maximumSemesters: parsed.data.maximumSemesters ?? row.maximumSemesters ?? maxDurationSemesters,
    creditHours: parsed.data.creditHours ?? row.creditHours ?? totalCreditHours,
    updatedBy: adminId(request),
  });
  response.json({
    success: true,
    message: 'Program updated',
    data: row,
    warnings: await programWarnings(row),
  });
}
export async function updateSession(request: Request, response: Response): Promise<void> {
  const parsed = sessionSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    response.status(400).json({
      success: false,
      message: 'Invalid admission session details',
      errors: parsed.success ? [] : parsed.error.issues,
    });
    return;
  }
  const id = request.params.id;
  if (!id || Array.isArray(id)) {
    response.status(400).json({ success: false, message: 'Invalid session id', errors: [] });
    return;
  }
  const row = await AdmissionSession.findByPk(id);
  if (!row) {
    response
      .status(404)
      .json({ success: false, message: 'Admission session not found', errors: [] });
    return;
  }
  const start = parsed.data.applicationStartDate ?? String(row.get('applicationStartDate'));
  const end = parsed.data.applicationEndDate ?? String(row.get('applicationEndDate'));
  if (start > end) {
    response.status(400).json({
      success: false,
      message: 'Application opening date must not be after the closing date',
      errors: [],
    });
    return;
  }
  const link = await sessionLinkProblem({
    academicYearId:
      parsed.data.academicYearId === undefined ? row.academicYearId : parsed.data.academicYearId,
    intakeSemesterId:
      parsed.data.intakeSemesterId === undefined
        ? row.intakeSemesterId
        : parsed.data.intakeSemesterId,
    sessionType: parsed.data.sessionType ?? row.sessionType,
  });
  if (link.problem) {
    response.status(400).json({ success: false, message: link.problem, errors: [] });
    return;
  }
  await row.update({
    ...parsed.data,
    ...(parsed.data.academicYearId !== undefined || parsed.data.intakeSemesterId !== undefined
      ? { academicYearId: link.academicYearId ?? null }
      : {}),
  });
  response.json({ success: true, message: 'Admission session updated', data: row });
}
export async function updateSessionProgram(request: Request, response: Response): Promise<void> {
  const parsed = programSessionSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    response.status(400).json({
      success: false,
      message: 'Invalid programme admission configuration',
      errors: parsed.success ? [] : parsed.error.issues,
    });
    return;
  }
  const id = request.params.id;
  const sessionId = request.params.sessionId;
  if (!id || Array.isArray(id) || !sessionId || Array.isArray(sessionId)) {
    response.status(400).json({
      success: false,
      message: 'Invalid programme admission configuration id',
      errors: [],
    });
    return;
  }
  const row = await ProgramAdmissionSession.findOne({
    where: { id, admissionSessionId: sessionId },
  });
  if (!row) {
    response
      .status(404)
      .json({ success: false, message: 'Programme admission configuration not found', errors: [] });
    return;
  }
  if (parsed.data.curriculumVersionId) {
    const offeringProblem = await sessionProgramProblem(
      row.programId,
      row.admissionSessionId,
      parsed.data.curriculumVersionId
    );
    if (offeringProblem) {
      response.status(400).json({ success: false, message: offeringProblem, errors: [] });
      return;
    }
  }
  await row.update(parsed.data);
  response.json({ success: true, message: 'Program-session configuration updated', data: row });
}

export async function getProgram(request: Request, response: Response): Promise<void> {
  const id = Number(request.params.id);
  if (!Number.isInteger(id) || id <= 0) { response.status(400).json({ success: false, message: 'Invalid programme id', errors: [] }); return; }
  const row = await Program.findByPk(id);
  if (!row) { response.status(404).json({ success: false, message: 'Programme not found', errors: [] }); return; }
  response.json({ success: true, message: 'Programme retrieved', data: row });
}
