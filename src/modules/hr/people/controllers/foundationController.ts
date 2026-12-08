import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, pageParams, paged, paramId, optionalQueryId, optionalQueryString } from '../../access/services/hrHttp.js';
import { loadSettings } from '../../access/services/settingsService.js';
import { listPermissions, listRoles, getRolePermissions, setRolePermissions, assignUserRole } from '../../access/services/accessService.js';
import { getOrgTree, checkGradeInUse, checkDesignationInUse, checkOfficeInUse, validatePositionOwner, getPositionHeadcountSnapshot } from '../services/orgService.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { validateTemplate } from '../services/employeeNumberTemplate.js';
import { EmployeeNumberFormat, EmployeeNumberRegistry, HrGrade, HrDesignation, HrPosition, OrgOffice } from '../models/foundation.js';
import { HrEmployeeType } from '../models/employee.js';
import { Op } from 'sequelize';

// ---- Settings ----
export async function getSettings(_request: Request, response: Response): Promise<void> {
  const s = await loadSettings();
  ok(response, 'OK', s.toJSON());
}

const settingsSchema = z.object({
  allowSelfApproval: z.boolean().optional(),
  documentExpiryWarningDays: z.number().int().min(1).optional(),
  contractExpiryWarningDays: z.number().int().min(1).optional(),
  probationWarningDays: z.number().int().min(1).optional(),
  retirementAge: z.number().int().min(1).nullable().optional(),
  defaultNoticePeriodDays: z.number().int().min(1).nullable().optional(),
  standardWeeklyHours: z.number().int().min(1).nullable().optional(),
  visitingFacultyFteWeight: z.number().min(0).max(1).nullable().optional(),
  staffPasswordMinLength: z.number().int().min(6).max(50).optional(),
}).strict();

export async function patchSettings(request: Request, response: Response): Promise<void> {
  const data = parseBody(settingsSchema, request.body);
  const { HrSettings } = await import('../models/foundation.js');
  let row = await HrSettings.findByPk(1);
  if (!row) row = await HrSettings.create({ id: 1 });
  await row.update({ ...data, updatedBy: request.authenticatedUser?.id });
  await audit(request.authenticatedUser?.id ?? null, 'HR_SETTINGS_CHANGED', 'HrSettings', 1, data);
  ok(response, 'Settings updated', row.toJSON());
}

// ---- Access management ----
export async function getPermissions(_request: Request, response: Response): Promise<void> {
  ok(response, 'OK', await listPermissions());
}
export async function getRoles(_request: Request, response: Response): Promise<void> {
  ok(response, 'OK', await listRoles());
}
export async function getRolePerms(request: Request, response: Response): Promise<void> {
  const roleId = paramId(request);
  ok(response, 'OK', await getRolePermissions(roleId));
}
export async function putRolePerms(request: Request, response: Response): Promise<void> {
  const roleId = paramId(request);
  const { permissionCodes } = parseBody(z.object({ permissionCodes: z.array(z.string()) }).strict(), request.body);
  const result = await setRolePermissions({ roleId, permissionCodes, actorUserId: request.authenticatedUser!.id, actorRole: request.authenticatedRole!.name });
  ok(response, 'Role permissions updated', result);
}
export async function postUserRole(request: Request, response: Response): Promise<void> {
  const userId = paramId(request, 'userId');
  const { roleName } = parseBody(z.object({ roleName: z.string() }).strict(), request.body);
  const result = await assignUserRole({ userId, roleName, actorUserId: request.authenticatedUser!.id, actorRole: request.authenticatedRole!.name });
  ok(response, 'User role updated', result);
}

// ---- Org tree ----
export async function getOrgTreeHandler(_request: Request, response: Response): Promise<void> {
  ok(response, 'OK', await getOrgTree());
}

// ---- Offices ----
const officeSchema = z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(180), parentOfficeId: z.number().int().positive().nullable().optional(), officeType: z.enum(['ADMINISTRATIVE', 'SERVICE', 'RESEARCH_CENTRE', 'OTHER']).optional(), headUserId: z.number().int().positive().nullable().optional(), isActive: z.boolean().optional() }).strict();
export async function listOffices(request: Request, response: Response): Promise<void> {
  const page = pageParams(request.query as Record<string, unknown>);
  const offices = await OrgOffice.findAndCountAll({ ...page, order: [['name', 'ASC']] });
  paged(response, 'OK', offices.rows.map((r) => r.toJSON()), offices.count, page);
}
export async function createOffice(request: Request, response: Response): Promise<void> {
  const data = parseBody(officeSchema, request.body);
  const office = await OrgOffice.create(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_OFFICE_CREATED', 'OrgOffice', office.id as number, { code: data.code });
  created(response, 'Office created', office.toJSON());
}
export async function getOffice(request: Request, response: Response): Promise<void> {
  const office = await OrgOffice.findByPk(paramId(request));
  if (!office) throw new HrError('Office not found', 404);
  ok(response, 'OK', office.toJSON());
}
export async function patchOffice(request: Request, response: Response): Promise<void> {
  const office = await OrgOffice.findByPk(paramId(request));
  if (!office) throw new HrError('Office not found', 404);
  const data = parseBody(officeSchema.partial(), request.body);
  if (data.isActive === false) await checkOfficeInUse(office.id as number);
  await office.update(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_OFFICE_UPDATED', 'OrgOffice', office.id as number, data);
  ok(response, 'Office updated', office.toJSON());
}

// ---- Grades ----
const gradeSchema = z.object({ code: z.string().min(1).max(40), name: z.string().min(1).max(120), category: z.enum(['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT']), levelOrder: z.number().int().min(1).optional(), isActive: z.boolean().optional() }).strict();
export async function listGrades(request: Request, response: Response): Promise<void> {
  const page = pageParams(request.query as Record<string, unknown>);
  const rows = await HrGrade.findAndCountAll({ ...page, order: [['levelOrder', 'ASC']] });
  paged(response, 'OK', rows.rows.map((r) => r.toJSON()), rows.count, page);
}
export async function createGrade(request: Request, response: Response): Promise<void> {
  const data = parseBody(gradeSchema, request.body);
  const grade = await HrGrade.create(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_GRADE_CREATED', 'HrGrade', grade.id as number, { code: data.code });
  created(response, 'Grade created', grade.toJSON());
}
export async function patchGrade(request: Request, response: Response): Promise<void> {
  const grade = await HrGrade.findByPk(paramId(request));
  if (!grade) throw new HrError('Grade not found', 404);
  const data = parseBody(gradeSchema.partial(), request.body);
  if (data.isActive === false) await checkGradeInUse(grade.id as number);
  await grade.update(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_GRADE_UPDATED', 'HrGrade', grade.id as number, data);
  ok(response, 'Grade updated', grade.toJSON());
}

// ---- Designations ----
const designationSchema = z.object({
  code: z.string().min(1).max(40), title: z.string().min(1).max(150),
  category: z.enum(['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT']),
  academicRank: z.enum(['LECTURER', 'ASSISTANT_PROFESSOR', 'ASSOCIATE_PROFESSOR', 'PROFESSOR', 'INSTRUCTOR', 'LAB_ENGINEER', 'RESEARCH_ASSOCIATE', 'TEACHING_ASSISTANT', 'VISITING_FACULTY', 'ADJUNCT_FACULTY']).nullable().optional(),
  defaultGradeId: z.number().int().positive().nullable().optional(), isTeaching: z.boolean().optional(), isActive: z.boolean().optional(),
}).strict();
export async function listDesignations(request: Request, response: Response): Promise<void> {
  const page = pageParams(request.query as Record<string, unknown>);
  const rows = await HrDesignation.findAndCountAll({ ...page, order: [['title', 'ASC']] });
  paged(response, 'OK', rows.rows.map((r) => r.toJSON()), rows.count, page);
}
export async function createDesignation(request: Request, response: Response): Promise<void> {
  const data = parseBody(designationSchema, request.body);
  const des = await HrDesignation.create(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_DESIGNATION_CREATED', 'HrDesignation', des.id as number, { code: data.code });
  created(response, 'Designation created', des.toJSON());
}
export async function patchDesignation(request: Request, response: Response): Promise<void> {
  const des = await HrDesignation.findByPk(paramId(request));
  if (!des) throw new HrError('Designation not found', 404);
  const data = parseBody(designationSchema.partial(), request.body);
  if (data.isActive === false) await checkDesignationInUse(des.id as number);
  await des.update(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_DESIGNATION_UPDATED', 'HrDesignation', des.id as number, data);
  ok(response, 'Designation updated', des.toJSON());
}

// ---- Positions ----
const positionSchema = z.object({
  code: z.string().min(1).max(40), designationId: z.number().int().positive(), departmentId: z.number().int().positive().nullable().optional(),
  academicUnitId: z.number().int().positive().nullable().optional(), officeId: z.number().int().positive().nullable().optional(),
  gradeId: z.number().int().positive().nullable().optional(), sanctionedHeadcount: z.number().int().min(1).optional(),
  status: z.enum(['PLANNED', 'APPROVED', 'FROZEN', 'ABOLISHED']).optional(), reportsToPositionId: z.number().int().positive().nullable().optional(),
  effectiveFrom: z.string().date(), effectiveUntil: z.string().date().nullable().optional(), notes: z.string().optional(),
}).strict();
export async function listPositions(request: Request, response: Response): Promise<void> {
  const q = request.query as Record<string, unknown>;
  const page = pageParams(q);
  const where: Record<string, unknown> = {};
  if (optionalQueryId(q.departmentId)) where['departmentId'] = optionalQueryId(q.departmentId);
  if (optionalQueryId(q.academicUnitId)) where['academicUnitId'] = optionalQueryId(q.academicUnitId);
  if (optionalQueryId(q.officeId)) where['officeId'] = optionalQueryId(q.officeId);
  if (optionalQueryString(q.status)) where['status'] = optionalQueryString(q.status);
  const rows = await HrPosition.findAndCountAll({ where, ...page, order: [['code', 'ASC']] });
  const positions = await Promise.all(rows.rows.map(async (row) => ({
    ...row.toJSON(),
    ...await getPositionHeadcountSnapshot(Number(row.id), Number(row.sanctionedHeadcount ?? 0)),
  })));
  paged(response, 'OK', positions, rows.count, page);
}
export async function createPosition(request: Request, response: Response): Promise<void> {
  const data = parseBody(positionSchema, request.body);
  await validatePositionOwner(data);
  const pos = await HrPosition.create({ ...data, createdBy: request.authenticatedUser?.id });
  await audit(request.authenticatedUser?.id ?? null, 'HR_POSITION_CREATED', 'HrPosition', pos.id as number, { code: data.code });
  created(response, 'Position created', pos.toJSON());
}
export async function getPosition(request: Request, response: Response): Promise<void> {
  const pos = await HrPosition.findByPk(paramId(request));
  if (!pos) throw new HrError('Position not found', 404);
  const json = pos.toJSON() as Record<string, unknown>;
  const headcount = await getPositionHeadcountSnapshot(Number(pos.id), Number(pos.sanctionedHeadcount ?? 0));
  ok(response, 'OK', { ...json, ...headcount });
}
export async function patchPosition(request: Request, response: Response): Promise<void> {
  const pos = await HrPosition.findByPk(paramId(request));
  if (!pos) throw new HrError('Position not found', 404);
  const data = parseBody(positionSchema.partial(), request.body);
  const merged = { departmentId: pos.departmentId, academicUnitId: pos.academicUnitId, officeId: pos.officeId, ...data };
  await validatePositionOwner(merged);
  if (data.sanctionedHeadcount !== undefined) {
    const headcount = await getPositionHeadcountSnapshot(Number(pos.id), Number(pos.sanctionedHeadcount ?? 0));
    if (data.sanctionedHeadcount < headcount.filledCount + headcount.reservedCount) {
      throw new HrError(`Cannot reduce headcount below the ${headcount.filledCount} filled and ${headcount.reservedCount} reserved slot(s)`, 409);
    }
  }
  await pos.update(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_POSITION_UPDATED', 'HrPosition', pos.id as number, data);
  ok(response, 'Position updated', pos.toJSON());
}

// ---- Employee number formats ----
const numberFormatSchema = z.object({
  code: z.string().min(1).max(40), name: z.string().min(1).max(150), template: z.string().min(1).max(160),
  sequenceScope: z.enum(['GLOBAL', 'YEAR', 'CATEGORY', 'CATEGORY_YEAR']).optional(),
  sequenceStart: z.number().int().min(1).optional(), appliesToCategories: z.array(z.string()).nullable().optional(),
  effectiveFrom: z.string().date(), effectiveUntil: z.string().date().nullable().optional(),
}).strict();

export async function listNumberFormats(request: Request, response: Response): Promise<void> {
  const page = pageParams(request.query as Record<string, unknown>);
  const rows = await EmployeeNumberFormat.findAndCountAll({ ...page, order: [['code', 'ASC']] });
  paged(response, 'OK', rows.rows.map((r) => r.toJSON()), rows.count, page);
}
export async function createNumberFormat(request: Request, response: Response): Promise<void> {
  const data = parseBody(numberFormatSchema, request.body);
  const errors = validateTemplate(data.template);
  if (errors.length) throw new HrError('Invalid template', 400, errors);
  const fmt = await EmployeeNumberFormat.create({ ...data, status: 'DRAFT', createdBy: request.authenticatedUser?.id });
  await audit(request.authenticatedUser?.id ?? null, 'HR_NUMBER_FORMAT_CREATED', 'EmployeeNumberFormat', fmt.id as number, { code: data.code });
  created(response, 'Number format created', fmt.toJSON());
}
export async function patchNumberFormat(request: Request, response: Response): Promise<void> {
  const fmt = await EmployeeNumberFormat.findByPk(paramId(request));
  if (!fmt) throw new HrError('Number format not found', 404);
  if (fmt.status !== 'DRAFT') throw new HrError('Only draft formats can be edited', 409);
  const data = parseBody(numberFormatSchema.partial(), request.body);
  if (data.template) { const errors = validateTemplate(data.template); if (errors.length) throw new HrError('Invalid template', 400, errors); }
  await fmt.update(data);
  ok(response, 'Number format updated', fmt.toJSON());
}
export async function publishNumberFormat(request: Request, response: Response): Promise<void> {
  const fmt = await EmployeeNumberFormat.findByPk(paramId(request));
  if (!fmt) throw new HrError('Number format not found', 404);
  if (fmt.status !== 'DRAFT') throw new HrError('Only draft formats can be published', 409);
  const overlapping = await EmployeeNumberFormat.findAll({
    where: { status: 'PUBLISHED', id: { [Op.ne]: fmt.id as number }, effectiveFrom: { [Op.lte]: fmt.effectiveUntil ?? '9999-12-31' }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: fmt.effectiveFrom } }] },
  });
  const fmtCats: string[] = Array.isArray(fmt.appliesToCategories) ? fmt.appliesToCategories : [];
  const conflicts = overlapping.filter((other) => { const oCats: string[] = Array.isArray(other.appliesToCategories) ? other.appliesToCategories : []; return fmtCats.length === 0 || oCats.length === 0 || fmtCats.some((c) => oCats.includes(c)); });
  if (conflicts.length) throw new HrError('An overlapping published format exists for the same category and date range', 409, conflicts.map((c) => ({ id: c.id, code: c.code })));
  await fmt.update({ status: 'PUBLISHED' });
  await audit(request.authenticatedUser?.id ?? null, 'HR_NUMBER_FORMAT_PUBLISHED', 'EmployeeNumberFormat', fmt.id as number, {});
  ok(response, 'Number format published', fmt.toJSON());
}
export async function previewNumberFormat(request: Request, response: Response): Promise<void> {
  const { template, category, departmentCode, date, sequence } = parseBody(
    z.object({ template: z.string(), category: z.string().optional(), departmentCode: z.string().nullable().optional(), date: z.string().date().optional(), sequence: z.number().int().min(1).optional() }).strict(),
    request.body,
  );
  const errors = validateTemplate(template);
  if (errors.length) { ok(response, 'Template validation failed', { valid: false, errors }); return; }
  const { renderEmployeeNumber } = await import('../services/employeeNumberTemplate.js');
  const year = date ? Number(date.slice(0, 4)) : new Date().getFullYear();
  const sample = renderEmployeeNumber(template, { year, category: category ?? 'FACULTY', departmentCode: departmentCode ?? null }, sequence ?? 1);
  ok(response, 'OK', { valid: true, sample, errors: [] });
}

const employeeTypeSchema = z.object({ code: z.string().trim().min(1).max(60), name: z.string().trim().min(1).max(150), category: z.string().trim().min(1).max(40), isActive: z.boolean().optional() }).strict();
export async function listEmployeeTypes(_request: Request, response: Response): Promise<void> { const rows = await HrEmployeeType.findAll({ order: [['name', 'ASC']] }); ok(response, 'Employee types retrieved', rows.map((row) => row.toJSON())); }
export async function createEmployeeType(request: Request, response: Response): Promise<void> { const data = parseBody(employeeTypeSchema, request.body); const row = await HrEmployeeType.create(data); await audit(request.authenticatedUser?.id ?? null, 'HR_EMPLOYEE_TYPE_CREATED', 'HrEmployeeType', row.id as number, { newValues: data }); created(response, 'Employee type created', row.toJSON()); }
export async function patchEmployeeType(request: Request, response: Response): Promise<void> { const row = await HrEmployeeType.findByPk(paramId(request)); if (!row) throw new HrError('Employee type not found', 404); const data = parseBody(employeeTypeSchema.partial(), request.body); const old = row.toJSON(); await row.update(data); await audit(request.authenticatedUser?.id ?? null, 'HR_EMPLOYEE_TYPE_UPDATED', 'HrEmployeeType', row.id as number, { oldValues: old, newValues: row.toJSON() }); ok(response, 'Employee type updated', row.toJSON()); }

// ---- Employee number registry ----
export async function listRegistry(request: Request, response: Response): Promise<void> {
  const page = pageParams(request.query as Record<string, unknown>);
  const rows = await EmployeeNumberRegistry.findAndCountAll({ ...page, order: [['issuedAt', 'DESC']] });
  paged(response, 'OK', rows.rows.map((r) => r.toJSON()), rows.count, page);
}
export async function voidNumber(request: Request, response: Response): Promise<void> {
  const reg = await EmployeeNumberRegistry.findByPk(paramId(request));
  if (!reg) throw new HrError('Registry entry not found', 404);
  if (reg.status === 'VOID') throw new HrError('Number is already voided', 409);
  const { voidReason } = parseBody(z.object({ voidReason: z.string().min(1) }).strict(), request.body);
  await reg.update({ status: 'VOID', voidReason });
  await audit(request.authenticatedUser?.id ?? null, 'HR_NUMBER_VOIDED', 'EmployeeNumberRegistry', reg.id as number, { employeeNumber: reg.employeeNumber, voidReason });
  ok(response, 'Number voided', reg.toJSON());
}
