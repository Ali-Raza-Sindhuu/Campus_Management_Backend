import type { Request, Response } from 'express';
import { z } from 'zod';
import { AcademicUnit, AdmissionSession, Degree, DegreeType, Department, Program, ProgramAdmissionSession, User } from '../models/index.js';

const active = { isActive: true };
const unitType = z.enum(['FACULTY', 'SCHOOL', 'INSTITUTE', 'COLLEGE', 'CENTER', 'OTHER']);
const academicUnitSchema = z.object({
  code: z.string().trim().min(1).max(40), name: z.string().trim().min(2).max(180), unitType,
  parentId: z.coerce.number().int().positive().nullable().optional(), description: z.string().trim().max(5000).nullable().optional(),
  headUserId: z.coerce.number().int().positive().nullable().optional(), contactEmail: z.string().email().max(190).nullable().optional(),
  contactPhone: z.string().trim().max(30).nullable().optional(), establishedOn: z.string().date().nullable().optional(), isActive: z.boolean().optional(),
}).strict();
const degreeTypeSchema = z.object({ code: z.string().trim().min(1).max(30), name: z.string().trim().min(2).max(120), description: z.string().trim().max(5000).nullable().optional(), level: z.string().trim().max(40).nullable().optional(), isActive: z.boolean().optional() }).strict();
const departmentSchema = z.object({ name: z.string().trim().min(2).max(150), code: z.string().trim().min(1).max(30), description: z.string().trim().max(5000).nullable().optional(), academicUnitId: z.coerce.number().int().positive().nullable().optional(), isActive: z.boolean().optional() }).strict();
const degreeSchema = z.object({ name: z.string().trim().min(2).max(150), abbreviation: z.string().trim().min(1).max(20), description: z.string().trim().max(5000).nullable().optional(), typicalDuration: z.string().trim().max(50).nullable().optional(), degreeTypeId: z.coerce.number().int().positive().nullable().optional(), isActive: z.boolean().optional() }).strict();
const programSchema = z.object({ departmentId: z.coerce.number().int().positive(), degreeId: z.coerce.number().int().positive(), name: z.string().trim().min(2).max(180), code: z.string().trim().min(1).max(40), description: z.string().trim().max(5000).nullable().optional(), duration: z.string().trim().max(50).nullable().optional(), creditHours: z.coerce.number().int().nonnegative().nullable().optional(), isActive: z.boolean().optional() }).strict();
const documentRequirementSchema = z.object({
  documentType: z.enum(['PHOTOGRAPH', 'SIGNATURE', 'CNIC', 'GUARDIAN_CNIC', 'MATRIC_CERTIFICATE', 'MATRIC_TRANSCRIPT', 'INTERMEDIATE_CERTIFICATE', 'INTERMEDIATE_TRANSCRIPT', 'PREVIOUS_DEGREE', 'ADDITIONAL']),
  required: z.boolean(),
}).strict();
const programSessionSchema = z.object({
  paymentTiming: z.enum(['BEFORE_SUBMISSION', 'AFTER_SUBMISSION']).default('AFTER_SUBMISSION'),
  applicationFee: z.coerce.number().finite().min(0),
  availableSeats: z.coerce.number().int().min(0),
  minimumPercentage: z.coerce.number().min(0).max(100).nullable().optional(),
  eligibilityDescription: z.string().trim().max(5000).nullable().optional(),
  requiredQualifications: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  requiredDocuments: z.array(documentRequirementSchema).max(20).optional(),
  isAvailable: z.boolean().optional(),
}).strict();
const sessionSchema = z.object({
  name: z.string().trim().min(2).max(100),
  academicYear: z.string().trim().min(1).max(20),
  sessionType: z.enum(['SPRING', 'FALL', 'SUMMER', 'OTHER']),
  applicationStartDate: z.string().date(),
  applicationEndDate: z.string().date(),
  description: z.string().trim().max(5000).nullable().optional(),
  status: z.enum(['DRAFT', 'UPCOMING', 'OPEN', 'CLOSED', 'ARCHIVED']),
  isActive: z.boolean(),
}).strict();
export async function publicDepartments(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Departments retrieved', data: await Department.findAll({ where: active, include: [{ model: AcademicUnit, as: 'academicUnit', required: false, where: active }], order: [['name', 'ASC']] }) }); }
export async function publicDegrees(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Degrees retrieved', data: await Degree.findAll({ where: active, include: [{ model: DegreeType, as: 'degreeType', required: false, where: active }], order: [['name', 'ASC']] }) }); }
export async function publicPrograms(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Programs retrieved', data: await Program.findAll({ where: active, include: [{ model: Department, as: 'department', where: active, include: [{ model: AcademicUnit, as: 'academicUnit', required: false, where: active }] }, { model: Degree, as: 'degree', where: active, include: [{ model: DegreeType, as: 'degreeType', required: false, where: active }] }], order: [['name', 'ASC']] }) }); }
export async function publicSessions(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Admission sessions retrieved', data: await AdmissionSession.findAll({ where: { ...active, status: ['UPCOMING', 'OPEN'] }, order: [['applicationStartDate', 'ASC']] }) }); }
export async function publicSessionPrograms(request: Request, response: Response): Promise<void> { const rows = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: request.params.id, isAvailable: true }, include: [{ model: Program, as: 'program', where: active, include: [{ model: Department, as: 'department', where: active }, { model: Degree, as: 'degree', where: active }] }] }); response.json({ success: true, message: 'Session programs retrieved', data: rows }); }

const adminId = (request: Request): number | null => request.authenticatedUser?.id ?? null;
const pathId = (request: Request): string | undefined => typeof request.params.id === 'string' ? request.params.id : undefined;
function invalid(response: Response, message: string, issues: unknown = []): void { response.status(400).json({ success: false, message, errors: issues }); }
async function ensureUser(id: number | null | undefined): Promise<void> { if (id !== null && id !== undefined && !(await User.findByPk(id))) throw Object.assign(new Error('Head user not found'), { status: 404 }); }
async function ensureParent(id: number, parentId: number | null | undefined): Promise<void> {
  if (parentId == null) return;
  if (id === parentId) throw Object.assign(new Error('An academic unit cannot be its own parent'), { status: 400 });
  const parent = await AcademicUnit.findByPk(parentId);
  if (!parent) throw Object.assign(new Error('Parent academic unit not found'), { status: 404 });
  if (!parent.isActive) throw Object.assign(new Error('Parent academic unit must be active'), { status: 400 });
  const visited = new Set<number>(); let current: AcademicUnit | null = parent;
  while (current?.parentId != null) {
    if (visited.has(current.id) || current.id === id) throw Object.assign(new Error('Academic unit hierarchy would create a cycle'), { status: 400 });
    visited.add(current.id); current = await AcademicUnit.findByPk(current.parentId);
  }
}
export async function adminAcademicUnits(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Academic units retrieved', data: await AcademicUnit.findAll({ include: [{ model: AcademicUnit, as: 'parent', required: false }, { model: Department, as: 'departments', required: false }], order: [['name', 'ASC']] }) }); }
export async function getAcademicUnit(request: Request, response: Response): Promise<void> { const row = await AcademicUnit.findByPk(pathId(request), { include: [{ model: AcademicUnit, as: 'parent', required: false }, { model: AcademicUnit, as: 'children', required: false }, { model: Department, as: 'departments', required: false }] }); if (!row) { response.status(404).json({ success: false, message: 'Academic unit not found', errors: [] }); return; } response.json({ success: true, message: 'Academic unit retrieved', data: row }); }
export async function createAcademicUnit(request: Request, response: Response): Promise<void> { const parsed = academicUnitSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid academic unit details', parsed.error.issues); await ensureParent(0, parsed.data.parentId); await ensureUser(parsed.data.headUserId); const row = await AcademicUnit.create({ ...parsed.data, createdBy: adminId(request), updatedBy: adminId(request) }); response.status(201).json({ success: true, message: 'Academic unit created', data: row }); }
export async function updateAcademicUnit(request: Request, response: Response): Promise<void> { const row = await AcademicUnit.findByPk(pathId(request)); if (!row) { response.status(404).json({ success: false, message: 'Academic unit not found', errors: [] }); return; } const parsed = academicUnitSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return invalid(response, 'Invalid academic unit details', parsed.success ? [] : parsed.error.issues); await ensureParent(row.id, parsed.data.parentId === undefined ? row.parentId : parsed.data.parentId); await ensureUser(parsed.data.headUserId === undefined ? row.headUserId : parsed.data.headUserId); await row.update({ ...parsed.data, updatedBy: adminId(request) }); response.json({ success: true, message: 'Academic unit updated', data: row }); }
export async function adminDegreeTypes(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Degree types retrieved', data: await DegreeType.findAll({ include: [{ model: Degree, as: 'degrees', required: false }], order: [['name', 'ASC']] }) }); }
export async function createDegreeType(request: Request, response: Response): Promise<void> { const parsed = degreeTypeSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid degree type details', parsed.error.issues); const row = await DegreeType.create({ ...parsed.data, createdBy: adminId(request), updatedBy: adminId(request) }); response.status(201).json({ success: true, message: 'Degree type created', data: row }); }
export async function updateDegreeType(request: Request, response: Response): Promise<void> { const row = await DegreeType.findByPk(pathId(request)); if (!row) { response.status(404).json({ success: false, message: 'Degree type not found', errors: [] }); return; } const parsed = degreeTypeSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return invalid(response, 'Invalid degree type details', parsed.success ? [] : parsed.error.issues); await row.update({ ...parsed.data, updatedBy: adminId(request) }); response.json({ success: true, message: 'Degree type updated', data: row }); }
export async function createDepartment(request: Request, response: Response): Promise<void> { const parsed = departmentSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid department details', parsed.error.issues); if (parsed.data.academicUnitId && !(await AcademicUnit.findOne({ where: { id: parsed.data.academicUnitId, ...active } }))) return invalid(response, 'Academic unit not found or inactive'); const row = await Department.create(parsed.data); response.status(201).json({ success: true, message: 'Department created', data: row }); }
export async function createDegree(request: Request, response: Response): Promise<void> { const parsed = degreeSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid degree details', parsed.error.issues); if (parsed.data.degreeTypeId && !(await DegreeType.findOne({ where: { id: parsed.data.degreeTypeId, ...active } }))) return invalid(response, 'Degree type not found or inactive'); const row = await Degree.create(parsed.data); response.status(201).json({ success: true, message: 'Degree created', data: row }); }
export async function createProgram(request: Request, response: Response): Promise<void> { const parsed = programSchema.safeParse(request.body); if (!parsed.success) return invalid(response, 'Invalid program details', parsed.error.issues); if (!(await Department.findByPk(parsed.data.departmentId)) || !(await Degree.findByPk(parsed.data.degreeId))) return invalid(response, 'Program department and degree must exist'); const row = await Program.create(parsed.data); response.status(201).json({ success: true, message: 'Program created', data: row }); }
export async function createSession(request: Request, response: Response): Promise<void> {
  const parsed = sessionSchema.safeParse(request.body);
  if (!parsed.success || (parsed.success && parsed.data.applicationStartDate > parsed.data.applicationEndDate)) {
    response.status(400).json({ success: false, message: 'Invalid admission session details', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const row = await AdmissionSession.create(parsed.data);
  response.status(201).json({ success: true, message: 'Admission session created', data: row });
}
export async function createSessionProgram(request: Request, response: Response): Promise<void> {
  const parsed = programSessionSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ success: false, message: 'Invalid programme admission configuration', errors: parsed.error.issues });
    return;
  }
  const row = await ProgramAdmissionSession.create({
    ...parsed.data,
    requiredQualifications: parsed.data.requiredQualifications ?? [],
    requiredDocuments: parsed.data.requiredDocuments ?? [],
    admissionSessionId: request.params.sessionId,
    programId: request.params.programId,
  });
  response.status(201).json({ success: true, message: 'Program-session configuration created', data: row });
}

export async function adminDepartments(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Departments retrieved', data: await Department.findAll({ include: [{ model: AcademicUnit, as: 'academicUnit', required: false }], order: [['name', 'ASC']] }) }); }
export async function adminDegrees(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Degrees retrieved', data: await Degree.findAll({ include: [{ model: DegreeType, as: 'degreeType', required: false }], order: [['name', 'ASC']] }) }); }
export async function adminPrograms(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Programs retrieved', data: await Program.findAll({ include: [{ model: Department, as: 'department', include: [{ model: AcademicUnit, as: 'academicUnit', required: false }] }, { model: Degree, as: 'degree', include: [{ model: DegreeType, as: 'degreeType', required: false }] }], order: [['name', 'ASC']] }) }); }
export async function adminSessions(_request: Request, response: Response): Promise<void> {
  const sessions = await AdmissionSession.findAll({
    include: [{
      model: ProgramAdmissionSession,
      as: 'programs',
      include: [{ model: Program, as: 'program', include: [{ model: Department, as: 'department' }, { model: Degree, as: 'degree' }] }],
    }],
    order: [['applicationStartDate', 'DESC']],
  });
  response.json({ success: true, message: 'Admission sessions retrieved', data: sessions });
}
export async function updateDepartment(request: Request, response: Response): Promise<void> { const row = await Department.findByPk(pathId(request)); if (!row) { response.status(404).json({ success: false, message: 'Department not found', errors: [] }); return; } const parsed = departmentSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return invalid(response, 'Invalid department details', parsed.success ? [] : parsed.error.issues); if (parsed.data.academicUnitId && !(await AcademicUnit.findOne({ where: { id: parsed.data.academicUnitId, ...active } }))) return invalid(response, 'Academic unit not found or inactive'); await row.update(parsed.data); response.json({ success: true, message: 'Department updated', data: row }); }
export async function updateDegree(request: Request, response: Response): Promise<void> { const row = await Degree.findByPk(pathId(request)); if (!row) { response.status(404).json({ success: false, message: 'Degree not found', errors: [] }); return; } const parsed = degreeSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return invalid(response, 'Invalid degree details', parsed.success ? [] : parsed.error.issues); if (parsed.data.degreeTypeId && !(await DegreeType.findOne({ where: { id: parsed.data.degreeTypeId, ...active } }))) return invalid(response, 'Degree type not found or inactive'); await row.update(parsed.data); response.json({ success: true, message: 'Degree updated', data: row }); }
export async function updateProgram(request: Request, response: Response): Promise<void> { const row = await Program.findByPk(pathId(request)); if (!row) { response.status(404).json({ success: false, message: 'Program not found', errors: [] }); return; } const parsed = programSchema.partial().safeParse(request.body); if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) return invalid(response, 'Invalid program details', parsed.success ? [] : parsed.error.issues); const departmentId = parsed.data.departmentId ?? row.departmentId; const degreeId = parsed.data.degreeId ?? row.degreeId; if (!(await Department.findByPk(departmentId)) || !(await Degree.findByPk(degreeId))) return invalid(response, 'Program department and degree must exist'); await row.update(parsed.data); response.json({ success: true, message: 'Program updated', data: row }); }
export async function updateSession(request: Request, response: Response): Promise<void> {
  const parsed = sessionSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    response.status(400).json({ success: false, message: 'Invalid admission session details', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const id = request.params.id;
  if (!id || Array.isArray(id)) {
    response.status(400).json({ success: false, message: 'Invalid session id', errors: [] });
    return;
  }
  const row = await AdmissionSession.findByPk(id);
  if (!row) {
    response.status(404).json({ success: false, message: 'Admission session not found', errors: [] });
    return;
  }
  const start = parsed.data.applicationStartDate ?? String(row.get('applicationStartDate'));
  const end = parsed.data.applicationEndDate ?? String(row.get('applicationEndDate'));
  if (start > end) {
    response.status(400).json({ success: false, message: 'Application opening date must not be after the closing date', errors: [] });
    return;
  }
  await row.update(parsed.data);
  response.json({ success: true, message: 'Admission session updated', data: row });
}
export async function updateSessionProgram(request: Request, response: Response): Promise<void> {
  const parsed = programSessionSchema.partial().safeParse(request.body);
  if (!parsed.success || Object.keys(parsed.data ?? {}).length === 0) {
    response.status(400).json({ success: false, message: 'Invalid programme admission configuration', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }
  const id = request.params.id;
  const sessionId = request.params.sessionId;
  if (!id || Array.isArray(id) || !sessionId || Array.isArray(sessionId)) {
    response.status(400).json({ success: false, message: 'Invalid programme admission configuration id', errors: [] });
    return;
  }
  const row = await ProgramAdmissionSession.findOne({ where: { id, admissionSessionId: sessionId } });
  if (!row) {
    response.status(404).json({ success: false, message: 'Programme admission configuration not found', errors: [] });
    return;
  }
  await row.update(parsed.data);
  response.json({ success: true, message: 'Program-session configuration updated', data: row });
}
