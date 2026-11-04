import type { Request, Response } from 'express';
import type { Model, ModelStatic } from 'sequelize';
import { z } from 'zod';
import { AdmissionSession, Degree, Department, Program, ProgramAdmissionSession } from '../models/index.js';

const active = { isActive: true };
const documentRequirementSchema = z.object({
  documentType: z.enum(['PHOTOGRAPH', 'SIGNATURE', 'CNIC', 'GUARDIAN_CNIC', 'MATRIC_CERTIFICATE', 'MATRIC_TRANSCRIPT', 'INTERMEDIATE_CERTIFICATE', 'INTERMEDIATE_TRANSCRIPT', 'PREVIOUS_DEGREE', 'ADDITIONAL']),
  required: z.boolean(),
}).strict();
const programSessionSchema = z.object({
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
export async function publicDepartments(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Departments retrieved', data: await Department.findAll({ where: active, order: [['name', 'ASC']] }) }); }
export async function publicDegrees(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Degrees retrieved', data: await Degree.findAll({ where: active, order: [['name', 'ASC']] }) }); }
export async function publicPrograms(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Programs retrieved', data: await Program.findAll({ where: active, include: [{ model: Department, as: 'department', where: active }, { model: Degree, as: 'degree', where: active }], order: [['name', 'ASC']] }) }); }
export async function publicSessions(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Admission sessions retrieved', data: await AdmissionSession.findAll({ where: { ...active, status: ['UPCOMING', 'OPEN'] }, order: [['applicationStartDate', 'ASC']] }) }); }
export async function publicSessionPrograms(request: Request, response: Response): Promise<void> { const rows = await ProgramAdmissionSession.findAll({ where: { admissionSessionId: request.params.id, isAvailable: true }, include: [{ model: Program, as: 'program', where: active, include: [{ model: Department, as: 'department', where: active }, { model: Degree, as: 'degree', where: active }] }] }); response.json({ success: true, message: 'Session programs retrieved', data: rows }); }

export async function createDepartment(request: Request, response: Response): Promise<void> { const row = await Department.create(request.body); response.status(201).json({ success: true, message: 'Department created', data: row }); }
export async function createDegree(request: Request, response: Response): Promise<void> { const row = await Degree.create(request.body); response.status(201).json({ success: true, message: 'Degree created', data: row }); }
export async function createProgram(request: Request, response: Response): Promise<void> { const row = await Program.create(request.body); response.status(201).json({ success: true, message: 'Program created', data: row }); }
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

async function updateRecord(model: ModelStatic<Model>, request: Request, response: Response, message: string): Promise<void> { const id = request.params.id; if (!id || Array.isArray(id)) { response.status(400).json({ success: false, message: 'Invalid record id', errors: [] }); return; } const row = await model.findByPk(id); if (!row) { response.status(404).json({ success: false, message: 'Record not found', errors: [] }); return; } await row.update(request.body); response.json({ success: true, message, data: row }); }
export async function adminDepartments(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Departments retrieved', data: await Department.findAll({ order: [['name', 'ASC']] }) }); }
export async function adminDegrees(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Degrees retrieved', data: await Degree.findAll({ order: [['name', 'ASC']] }) }); }
export async function adminPrograms(_request: Request, response: Response): Promise<void> { response.json({ success: true, message: 'Programs retrieved', data: await Program.findAll({ include: [{ model: Department, as: 'department' }, { model: Degree, as: 'degree' }], order: [['name', 'ASC']] }) }); }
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
export async function updateDepartment(request: Request, response: Response): Promise<void> { await updateRecord(Department, request, response, 'Department updated'); }
export async function updateDegree(request: Request, response: Response): Promise<void> { await updateRecord(Degree, request, response, 'Degree updated'); }
export async function updateProgram(request: Request, response: Response): Promise<void> { await updateRecord(Program, request, response, 'Program updated'); }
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
