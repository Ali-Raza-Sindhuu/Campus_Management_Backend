import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, pageParams, paged, paramId, optionalQueryId, optionalQueryString, queryBool } from '../../access/services/hrHttp.js';
import { createEmployee, changeEmployeeStatus, rehireEmployee } from '../services/employeeService.js';
import { listEmployeesScoped, getEmployeeBlockers } from '../services/employeeQuery.js';
import { provisionAccount, resetAccountPassword, deactivateAccount } from '../../access/services/accountService.js';
import { encryptField, decryptField } from '../../access/services/cryptoService.js';
import { maskBankAccount, maskCnic, maskPassport } from '../../access/services/privacy.js';
import { logSensitiveAccess } from '../../access/services/sensitiveAccess.js';
import { scopeAllows } from '../../../../services/hr/scope.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import {
  HrEmployee,
  HrEmployeeAddress,
  HrEmergencyContact,
  HrDependant,
  HrBankAccount,
  HrEmployeeDocument,
  HrForeignDetails,
  HrEmployeeCondition,
  HrEmployeeStatusHistory,
  HrEmployeeChangeLog,
} from '../models/employee.js';
import { addDays, todayIso } from '../services/dates.js';
import { Op, QueryTypes } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { getPermissionsForRole } from '../../../../services/hr/permissionService.js';
import { assertReportingManagerChain } from '../services/employeeService.js';

const hrDocumentStorageDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../storage/private/hr-documents');

function assertEmployeeScope(request: Request, employee: InstanceType<typeof HrEmployee> | null): asserts employee is InstanceType<typeof HrEmployee> {
  if (!employee || !scopeAllows(request.hrScope!, {
    employeeId: Number(employee.id),
    departmentId: employee.primaryDepartmentId as number | null,
    officeId: employee.primaryOfficeId as number | null,
  })) throw new HrError('Employee not found', 404);
}
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---- EMPLOYEES CRUD ----

export async function listEmployeesHandler(request: Request, response: Response): Promise<void> {
  const q = request.query as Record<string, unknown>;
  const page = pageParams(q);
  const scope = request.hrScope!;

  const result = await listEmployeesScoped(
    {
      search: optionalQueryString(q.search),
      category: optionalQueryString(q.category),
      employmentType: optionalQueryString(q.employmentType),
      status: optionalQueryString(q.status),
      departmentId: optionalQueryId(q.departmentId),
      officeId: optionalQueryId(q.officeId),
      orgUnitId: optionalQueryId(q.orgUnitId),
      designationId: optionalQueryId(q.designationId),
      canTeach: q.canTeach === undefined ? undefined : queryBool(q.canTeach),
      canAdvise: q.canAdvise === undefined ? undefined : queryBool(q.canAdvise),
      canSupervise: q.canSupervise === undefined ? undefined : queryBool(q.canSupervise),
      canServeOnCommittees: q.canServeOnCommittees === undefined ? undefined : queryBool(q.canServeOnCommittees),
      limit: page.limit,
      offset: page.offset,
    },
    scope,
    false // always masked in list
  );

  paged(response, 'OK', result.rows, result.count, page);
}

const createEmployeeSchema = z.object({
  firstName: z.string().min(1).max(80),
  middleName: z.string().max(80).nullable().optional(),
  lastName: z.string().min(1).max(80),
  fatherOrHusbandName: z.string().max(150).nullable().optional(),
  category: z.enum(['FACULTY', 'ADMINISTRATIVE', 'TECHNICAL', 'SUPPORT', 'MANAGEMENT']),
  employmentType: z.enum(['PERMANENT', 'TENURE_TRACK', 'CONTRACT', 'VISITING', 'ADJUNCT', 'PART_TIME', 'PROBATION', 'INTERN']).optional(),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER']).nullable().optional(),
  dateOfBirth: z.string().date().nullable().optional(),
  nationality: z.string().length(2).optional(),
  isForeignNational: z.boolean().optional(),
  cnic: z.string().nullable().optional(),
  passportNumber: z.string().nullable().optional(),
  maritalStatus: z.enum(['SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED']).nullable().optional(),
  bloodGroup: z.string().max(10).nullable().optional(),
  personalEmail: z.string().email().nullable().optional(),
  personalPhone: z.string().max(40).nullable().optional(),
  officialEmail: z.string().email().nullable().optional(),
  primaryDepartmentId: z.number().int().positive().nullable().optional(),
  primaryOfficeId: z.number().int().positive().nullable().optional(),
  reportingManagerEmployeeId: z.number().int().positive().nullable().optional(),
  joiningDate: z.string().date().nullable().optional(),
  employeeTypeId: z.number().int().positive().nullable().optional(),
  designationId: z.number().int().positive().nullable().optional(),
  orgUnitId: z.number().int().positive().nullable().optional(),
  canTeach: z.boolean().optional(),
  canAdvise: z.boolean().optional(),
  canSupervise: z.boolean().optional(),
  canServeOnCommittees: z.boolean().optional(),
  subjectAreas: z.array(z.string().trim().min(1).max(150)).max(100).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
}).strict();

export async function createEmployeeHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(createEmployeeSchema, request.body);
  const result = await createEmployee(data, request.authenticatedUser?.id ?? null);
  created(response, 'Employee created', result.employee, { warnings: result.warnings });
}

export async function getEmployeeHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const employee = await HrEmployee.findByPk(id);
  if (!employee) throw new HrError('Employee not found', 404);

  // Check scope
  if (
    !scopeAllows(request.hrScope!, {
      employeeId: employee.id as number,
      departmentId: employee.primaryDepartmentId as number | null,
      officeId: employee.primaryOfficeId as number | null,
    })
  ) {
    throw new HrError('Employee not found', 404); // return 404 to avoid leaking existence
  }

  const reveal = queryBool(request.query.reveal);
  const json = employee.toJSON() as Record<string, any>;
  delete json.cnicActiveKey;

  if (reveal) {
    const permissions = await getPermissionsForRole(request.authenticatedRole?.name ?? '');
    if (!permissions.has('hr.employee.view_sensitive')) throw new HrError('Sensitive employee permission is required', 403);
    await logSensitiveAccess(request, {
      resourceType: 'HrEmployee',
      resourceId: employee.id as number,
      fieldGroup: 'IDENTITY',
      action: 'VIEW_UNMASKED_IDENTITY',
    });
  } else {
    if (json.cnic) json.cnic = maskCnic(json.cnic);
    if (json.passportNumber) json.passportNumber = maskPassport(json.passportNumber);
  }

  const [[qualifications], [experiences], [documents], [dependants], [assignments]] = await Promise.all([
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM hr_qualifications WHERE employee_id=:id', { replacements: { id }, type: QueryTypes.SELECT }).catch(() => [{ count: 0 }]),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM hr_experiences WHERE employee_id=:id', { replacements: { id }, type: QueryTypes.SELECT }).catch(() => [{ count: 0 }]),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM hr_employee_documents WHERE employee_id=:id', { replacements: { id }, type: QueryTypes.SELECT }).catch(() => [{ count: 0 }]),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM hr_dependants WHERE employee_id=:id', { replacements: { id }, type: QueryTypes.SELECT }).catch(() => [{ count: 0 }]),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM section_instructors WHERE employee_id=:id AND status IN (\'PLANNED\',\'CONFIRMED\')', { replacements: { id }, type: QueryTypes.SELECT }).catch(() => [{ count: 0 }]),
  ]);
  json.summary = { qualificationCount: Number(qualifications?.count ?? 0), experienceCount: Number(experiences?.count ?? 0), documentCount: Number(documents?.count ?? 0), dependantCount: Number(dependants?.count ?? 0), activeTeachingAssignmentCount: Number(assignments?.count ?? 0) };

  ok(response, 'OK', json);
}

export async function reportingLineHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request); const rows: Record<string, unknown>[] = []; const seen = new Set<number>(); let current: number | null = id;
  while (current) { if (seen.has(current)) throw new HrError('Reporting line cycle detected', 409); seen.add(current); const queryRows: Array<Record<string, unknown>> = await sequelize.query<Record<string, unknown>>('SELECT id,employee_number employeeNumber,full_name fullName,status,reporting_manager_employee_id reportingManagerEmployeeId FROM hr_employees WHERE id=:id', { replacements: { id: current }, type: QueryTypes.SELECT }); const row: Record<string, unknown> | undefined = queryRows[0]; if (!row) throw new HrError('Employee not found', 404); rows.push(row); current = row.reportingManagerEmployeeId ? Number(row.reportingManagerEmployeeId) : null; }
  ok(response, 'Reporting line retrieved', rows);
}

export async function lookupEmployeesHandler(request: Request, response: Response): Promise<void> {
  const q = request.query as Record<string, unknown>; const page = pageParams(q);
  const result = await listEmployeesScoped({ search: optionalQueryString(q.search), departmentId: optionalQueryId(q.departmentId), orgUnitId: optionalQueryId(q.orgUnitId), designationId: optionalQueryId(q.designationId), canTeach: q.canTeach === undefined ? undefined : queryBool(q.canTeach), canAdvise: q.canAdvise === undefined ? undefined : queryBool(q.canAdvise), canSupervise: q.canSupervise === undefined ? undefined : queryBool(q.canSupervise), limit: page.limit, offset: page.offset }, request.hrScope!, false);
  paged(response, 'Employee lookup retrieved', result.rows.map((row) => ({ id: row.id, employeeNumber: row.employeeNumber, name: row.fullName, status: row.status, category: row.category, designationId: row.designationId ?? null, departmentId: row.primaryDepartmentId ?? null, canTeach: row.canTeach, canAdvise: row.canAdvise, canSupervise: row.canSupervise })), result.count, page);
}

export async function archiveEmployeeHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request); const employee = await HrEmployee.findByPk(id); if (!employee) throw new HrError('Employee not found', 404);
  const references: Array<{ resource: string; count: number }> = [];
  for (const [resource, sql] of [['sectionInstructors', "SELECT COUNT(*) n FROM section_instructors WHERE employee_id=:id AND status IN ('PLANNED','CONFIRMED')"], ['advisorAssignments', "SELECT COUNT(*) n FROM cohort_advisors WHERE employee_id=:id AND status='ACTIVE'"], ['supervisions', "SELECT COUNT(*) n FROM thesis_supervisions WHERE employee_id=:id AND status='ACTIVE'"], ['payroll', "SELECT COUNT(*) n FROM hr_employee_compensations WHERE employee_id=:id AND status='ACTIVE'"]] as const) { const [row] = await sequelize.query<{ n: number }>(sql, { replacements: { id }, type: QueryTypes.SELECT }).catch(() => [{ n: 0 }]); if (Number(row?.n ?? 0)) references.push({ resource, count: Number(row.n) }); }
  if (references.length) throw new HrError('Employee cannot be archived while referenced by active records', 409, references);
  const result = await changeEmployeeStatus(id, 'ARCHIVED', new Date().toISOString().slice(0, 10), String(request.body?.reason ?? 'Archived by HR'), request.authenticatedUser?.id ?? null);
  ok(response, 'Employee archived', result);
}

export async function patchEmployeeHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const employee = await HrEmployee.findByPk(id);
  if (!employee) throw new HrError('Employee not found', 404);

  if (
    !scopeAllows(request.hrScope!, {
      employeeId: employee.id as number,
      departmentId: employee.primaryDepartmentId as number | null,
      officeId: employee.primaryOfficeId as number | null,
    })
  ) {
    throw new HrError('Employee not found', 404);
  }

  const data = parseBody(createEmployeeSchema.partial(), request.body);
  await assertReportingManagerChain(id, data.reportingManagerEmployeeId, undefined);
  if (data.primaryDepartmentId !== undefined && data.primaryDepartmentId !== employee.primaryDepartmentId) {
    const [row] = await sequelize.query<{ n: number }>("SELECT COUNT(*) AS n FROM section_instructors WHERE employee_id=:id AND status IN ('PLANNED','CONFIRMED')", { replacements: { id }, type: QueryTypes.SELECT });
    if (Number(row?.n ?? 0) > 0) throw new HrError('Department transfer requires the HR-2 transfer flow', 409, [{ field: 'primaryDepartmentId', message: 'Active teaching assignments exist', count: Number(row.n) }]);
  }
  if (data.canTeach === false) { const [row] = await sequelize.query<{ n: number }>("SELECT COUNT(*) AS n FROM section_instructors WHERE employee_id=:id AND status IN ('PLANNED','CONFIRMED')", { replacements: { id }, type: QueryTypes.SELECT }); if (Number(row?.n ?? 0) > 0) throw new HrError('Teaching flag cannot be disabled while active assignments exist', 409, [{ field: 'canTeach', message: 'Active section instructor assignments exist', count: Number(row.n) }]); }
  if (data.canAdvise === false) { const [row] = await sequelize.query<{ n: number }>("SELECT COUNT(*) AS n FROM cohort_advisors WHERE employee_id=:id AND status='ACTIVE'", { replacements: { id }, type: QueryTypes.SELECT }); if (Number(row?.n ?? 0) > 0) throw new HrError('Advising flag cannot be disabled while active advisees exist', 409, [{ field: 'canAdvise', message: 'Active advisor assignments exist', count: Number(row.n) }]); }
  const oldJson = employee.toJSON() as Record<string, any>;

  // Log changes
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined && oldJson[k] !== v) {
      await HrEmployeeChangeLog.create({
        employeeId: employee.id as number,
        fieldName: k,
        oldValue: k === 'cnic' ? maskCnic(String(oldJson[k])) : String(oldJson[k] ?? ''),
        newValue: k === 'cnic' ? maskCnic(String(v)) : String(v ?? ''),
        changedBy: request.authenticatedUser?.id ?? null,
        source: 'HR',
      });
    }
  }

  if (data.firstName || data.middleName || data.lastName) {
    const fn = data.firstName ?? employee.firstName;
    const mn = data.middleName !== undefined ? data.middleName : employee.middleName;
    const ln = data.lastName ?? employee.lastName;
    (data as any).fullName = [fn, mn, ln].filter(Boolean).join(' ').trim();
  }

  await employee.update({ ...data, updatedBy: request.authenticatedUser?.id ?? null });
  const sensitiveFields = new Set(['cnic', 'passportNumber']);
  const oldValues = Object.fromEntries(Object.keys(data).map((key) => [key, sensitiveFields.has(key) ? '[REDACTED]' : oldJson[key] ?? null]));
  const newValues = Object.fromEntries(Object.keys(data).map((key) => [key, sensitiveFields.has(key) ? '[REDACTED]' : (data as Record<string, unknown>)[key] ?? null]));
  await audit(request.authenticatedUser?.id ?? null, 'HR_EMPLOYEE_UPDATED', 'HrEmployee', employee.id as number, { oldValues, newValues });

  const updatedJson = employee.toJSON() as Record<string, any>;
  delete updatedJson.cnicActiveKey;
  if (updatedJson.cnic) updatedJson.cnic = maskCnic(updatedJson.cnic);
  ok(response, 'Employee updated', updatedJson);
}

export async function postStatusHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { status, effectiveDate, reason } = parseBody(
    z.object({ status: z.string(), effectiveDate: z.string().date(), reason: z.string().nullable().optional() }).strict(),
    request.body
  );

  const result = await changeEmployeeStatus(
    id,
    status as any,
    effectiveDate,
    reason ?? null,
    request.authenticatedUser?.id ?? null
  );

  ok(response, 'Status updated', result);
}

export async function getStatusHistoryHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const rows = await HrEmployeeStatusHistory.findAll({
    where: { employeeId: id },
    order: [['createdAt', 'DESC']],
  });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function getChangeLogHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const rows = await HrEmployeeChangeLog.findAll({
    where: { employeeId: id },
    order: [['createdAt', 'DESC']],
  });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

// ---- ADDRESSES & CONTACTS & DEPENDANTS ----

export async function listAddressesHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const rows = await HrEmployeeAddress.findAll({ where: { employeeId: id }, order: [['addressType', 'ASC']] });
  ok(response, 'OK', rows.map((row) => row.toJSON()));
}

export async function putAddressesHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { addresses } = parseBody(
    z.object({
      addresses: z.array(
        z.object({
          addressType: z.enum(['CURRENT', 'PERMANENT']),
          line1: z.string().min(1).max(200),
          line2: z.string().max(200).optional(),
          city: z.string().min(1).max(100),
          district: z.string().max(100).optional(),
          province: z.string().max(100).optional(),
          postalCode: z.string().max(20).optional(),
          country: z.string().length(2).optional(),
        }).strict()
      ),
    }).strict(),
    request.body
  );

  for (const addr of addresses) {
    const [existing] = await HrEmployeeAddress.findOrBuild({
      where: { employeeId: id, addressType: addr.addressType },
    });
    await existing.update(addr);
  }

  const updated = await HrEmployeeAddress.findAll({ where: { employeeId: id } });
  ok(response, 'Addresses updated', updated.map((u) => u.toJSON()));
}

export async function listEmergencyContactsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const rows = await HrEmergencyContact.findAll({ where: { employeeId: id }, order: [['priority', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createEmergencyContactHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(
    z.object({
      name: z.string().min(1).max(150),
      relationship: z.string().min(1).max(60),
      phone: z.string().min(1).max(40),
      alternatePhone: z.string().max(40).optional(),
      address: z.string().optional(),
      priority: z.number().int().min(1).optional(),
    }).strict(),
    request.body
  );

  const contact = await HrEmergencyContact.create({ ...data, employeeId: id });
  created(response, 'Emergency contact created', contact.toJSON());
}

export async function deleteEmergencyContactHandler(request: Request, response: Response): Promise<void> {
  const contactId = paramId(request, 'contactId');
  await HrEmergencyContact.destroy({ where: { id: contactId } });
  ok(response, 'Emergency contact deleted', null);
}

export async function listDependantsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const rows = await HrDependant.findAll({ where: { employeeId: id } });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createDependantHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(
    z.object({
      name: z.string().min(1).max(150),
      relationship: z.enum(['SPOUSE', 'CHILD', 'PARENT', 'SIBLING', 'OTHER']),
      dateOfBirth: z.string().date().optional(),
      cnicOrBform: z.string().max(40).optional(),
      isNominee: z.boolean().optional(),
      nominationSharePercent: z.number().min(0).max(100).optional(),
      linkedStudentUserId: z.number().int().positive().nullable().optional(),
    }).strict(),
    request.body
  );

  const dep = await HrDependant.create({ ...data, employeeId: id });
  created(response, 'Dependant created', dep.toJSON());
}

export async function deleteDependantHandler(request: Request, response: Response): Promise<void> {
  const depId = paramId(request, 'dependantId');
  await HrDependant.destroy({ where: { id: depId } });
  ok(response, 'Dependant deleted', null);
}

// ---- BANK ACCOUNTS (Encrypted) ----

export async function listBankAccountsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const reveal = queryBool(request.query.reveal);

  const rows = await HrBankAccount.findAll({ where: { employeeId: id } });

  if (reveal) {
    const permissions = await getPermissionsForRole(request.authenticatedRole?.name ?? '');
    if (!permissions.has('hr.employee.view_sensitive')) throw new HrError('Sensitive employee permission is required', 403);
    await logSensitiveAccess(request, {
      resourceType: 'HrBankAccount',
      resourceId: id,
      fieldGroup: 'BANK',
      action: 'VIEW_UNMASKED_BANK_ACCOUNT',
    });
  }

  const result = rows.map((r) => {
    const b = r.toJSON() as Record<string, any>;
    if (reveal) {
      b.accountNumber = decryptField(b.accountNumberEncrypted);
      b.iban = b.ibanEncrypted ? decryptField(b.ibanEncrypted) : null;
    } else {
      b.accountNumber = maskBankAccount(decryptField(b.accountNumberEncrypted));
      b.iban = b.ibanEncrypted ? '****' : null;
    }
    delete b.accountNumberEncrypted;
    delete b.ibanEncrypted;
    return b;
  });

  ok(response, 'OK', result);
}

export async function createBankAccountHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(
    z.object({
      bankName: z.string().min(1).max(120),
      branchName: z.string().max(120).optional(),
      accountTitle: z.string().min(1).max(150),
      accountNumber: z.string().min(4).max(50),
      iban: z.string().max(50).optional(),
      isPrimary: z.boolean().optional(),
    }).strict(),
    request.body
  );

  const last4 = data.accountNumber.slice(-4);
  const encryptedAcc = encryptField(data.accountNumber)!;
  const encryptedIban = data.iban ? encryptField(data.iban) : null;

  if (data.isPrimary) {
    await HrBankAccount.update({ isPrimary: false }, { where: { employeeId: id } });
  }

  const account = await HrBankAccount.create({
    employeeId: id,
    bankName: data.bankName,
    branchName: data.branchName ?? null,
    accountTitle: data.accountTitle,
    accountNumberEncrypted: encryptedAcc,
    accountLast4: last4,
    ibanEncrypted: encryptedIban,
    isPrimary: data.isPrimary ?? true,
    status: 'ACTIVE',
  });

  await audit(request.authenticatedUser?.id ?? null, 'HR_BANK_ACCOUNT_CREATED', 'HrBankAccount', account.id as number, { employeeId: id, last4 });

  created(response, 'Bank account added', {
    id: account.id,
    bankName: account.bankName,
    accountTitle: account.accountTitle,
    accountLast4: last4,
    isPrimary: account.isPrimary,
  });
}

// ---- DOCUMENTS ----

export async function listDocumentsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  assertEmployeeScope(request, await HrEmployee.findByPk(id));
  const rows = await HrEmployeeDocument.findAll({ where: { employeeId: id }, order: [['createdAt', 'DESC']] });
  ok(response, 'OK', rows.map((row) => {
    const data = row.toJSON() as Record<string, unknown>;
    delete data.filePath;
    delete data.documentNumber;
    return data;
  }));
}

export async function uploadEmployeeDocumentHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(z.object({
    documentType: z.string().trim().min(1).max(40),
    documentNumber: z.string().max(80).nullable().optional(),
    issueDate: z.string().date().nullable().optional(),
    expiryDate: z.string().date().nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  }).strict(), request.body);
  const file = request.file;
  if (!file) throw new HrError('Select a document file to upload', 400);
  const signatures: Record<string, (buffer: Buffer) => boolean> = {
    'application/pdf': (buffer) => buffer.subarray(0, 5).toString('ascii') === '%PDF-',
    'image/png': (buffer) => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'image/jpeg': (buffer) => buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255,
    'image/webp': (buffer) => buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP',
  };
  if (!signatures[file.mimetype]?.(file.buffer)) throw new HrError('The file contents do not match a supported PDF or image format', 400);
  assertEmployeeScope(request, await HrEmployee.findByPk(employeeId));
  await mkdir(hrDocumentStorageDirectory, { recursive: true });
  const storageName = randomUUID();
  const storagePath = path.join(hrDocumentStorageDirectory, storageName);
  const originalName = path.basename(file.originalname).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
  await writeFile(storagePath, file.buffer, { flag: 'wx' });
  try {
    const document = await HrEmployeeDocument.create({
      ...data,
      employeeId,
      filePath: storageName,
      originalName: originalName || 'employee-document',
      mimeType: file.mimetype,
      sizeBytes: file.size,
      verificationStatus: 'PENDING',
      uploadedBy: request.authenticatedUser?.id ?? null,
    });
    await audit(request.authenticatedUser?.id ?? null, 'HR_EMPLOYEE_DOCUMENT_UPLOADED', 'HrEmployeeDocument', document.id as number, { employeeId, documentType: data.documentType, sizeBytes: file.size });
    const result = document.toJSON() as Record<string, unknown>;
    delete result.filePath;
    delete result.documentNumber;
    created(response, 'Employee document uploaded for verification', result);
  } catch (error) {
    try {
      await unlink(storagePath);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Document save failed and the uploaded file could not be removed');
    }
    throw error;
  }
}

export async function downloadEmployeeDocumentHandler(request: Request, response: Response): Promise<void> {
  const documentId = paramId(request, 'documentId');
  const document = await HrEmployeeDocument.findByPk(documentId);
  if (!document) throw new HrError('Document not found', 404);
  const employee = await HrEmployee.findByPk(Number(document.employeeId));
  assertEmployeeScope(request, employee);
  const filePath = path.resolve(hrDocumentStorageDirectory, String(document.filePath));
  if (path.dirname(filePath) !== hrDocumentStorageDirectory) throw new HrError('Document not found', 404);
  let contents: Buffer;
  try {
    contents = await readFile(filePath);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') throw new HrError('Document file is unavailable', 404);
    throw error;
  }
  await logSensitiveAccess(request, { resourceType: 'HrEmployeeDocument', resourceId: documentId, fieldGroup: 'IDENTITY', action: 'DOCUMENT_DOWNLOAD' });
  response.type(String(document.mimeType)).attachment(String(document.originalName)).send(contents);
}

export async function verifyDocumentHandler(request: Request, response: Response): Promise<void> {
  const docId = paramId(request, 'documentId');
  const { action, rejectionReason } = parseBody(
    z.object({
      action: z.enum(['VERIFY', 'REJECT']),
      rejectionReason: z.string().optional(),
    }).strict(),
    request.body
  );

  const doc = await HrEmployeeDocument.findByPk(docId);
  if (!doc) throw new HrError('Document not found', 404);
  assertEmployeeScope(request, await HrEmployee.findByPk(Number(doc.employeeId)));

  const newStatus = action === 'VERIFY' ? 'VERIFIED' : 'REJECTED';
  await doc.update({
    verificationStatus: newStatus,
    verifiedBy: request.authenticatedUser?.id ?? null,
    verifiedAt: new Date(),
    rejectionReason: action === 'REJECT' ? rejectionReason ?? 'Document rejected' : null,
  });

  await audit(request.authenticatedUser?.id ?? null, 'HR_DOCUMENT_VERIFIED', 'HrEmployeeDocument', doc.id as number, { status: newStatus });
  ok(response, `Document ${newStatus.toLowerCase()}`, doc.toJSON());
}

export async function listExpiringDocumentsHandler(request: Request, response: Response): Promise<void> {
  const withinDays = Number(request.query.withinDays) || 30;
  const horizon = addDays(todayIso(), withinDays);

  const rows = await HrEmployeeDocument.findAll({
    where: {
      expiryDate: { [Op.lte]: horizon, [Op.gte]: todayIso() },
      verificationStatus: { [Op.ne]: 'REJECTED' },
    },
    order: [['expiryDate', 'ASC']],
  });

  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

// ---- FOREIGN DETAILS & CONDITIONS ----

export async function getForeignDetailsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const details = await HrForeignDetails.findOne({ where: { employeeId: id } });
  ok(response, 'OK', details ? details.toJSON() : null);
}

export async function putForeignDetailsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(
    z.object({
      passportNumber: z.string().optional(),
      passportIssueDate: z.string().date().optional(),
      passportExpiryDate: z.string().date().optional(),
      visaType: z.string().optional(),
      visaNumber: z.string().optional(),
      visaExpiryDate: z.string().date().optional(),
      workPermitNumber: z.string().optional(),
      workPermitExpiryDate: z.string().date().optional(),
      sponsorName: z.string().optional(),
      nocStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED']).optional(),
      policeClearanceStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED']).optional(),
      hecEquivalenceStatus: z.enum(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED']).optional(),
      arrivalDate: z.string().date().optional(),
      residencePermitExpiry: z.string().date().optional(),
      notes: z.string().optional(),
    }).strict(),
    request.body
  );

  const [details] = await HrForeignDetails.findOrBuild({ where: { employeeId: id } });
  await details.update(data);
  ok(response, 'Foreign details updated', details.toJSON());
}

export async function listConditionsHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const rows = await HrEmployeeCondition.findAll({ where: { employeeId: id }, order: [['deadline', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function patchConditionHandler(request: Request, response: Response): Promise<void> {
  const condId = paramId(request, 'conditionId');
  const cond = await HrEmployeeCondition.findByPk(condId);
  if (!cond) throw new HrError('Condition not found', 404);

  const data = parseBody(
    z.object({
      status: z.enum(['SUBMITTED', 'VERIFIED', 'WAIVED', 'FAILED', 'EXPIRED']).optional(),
      deadline: z.string().date().optional(),
      resolutionNotes: z.string().optional(),
    }).strict(),
    request.body
  );

  await cond.update({
    ...data,
    resolvedBy: request.authenticatedUser?.id ?? null,
    resolvedAt: new Date(),
  });

  ok(response, 'Condition updated', cond.toJSON());
}

export async function getBlockersHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const stage = (request.query.stage as any) || 'ACTIVATION';
  const result = await getEmployeeBlockers(id, stage);
  ok(response, 'OK', result);
}

// ---- ACCOUNTS ----

export async function provisionAccountHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const { roleName } = parseBody(z.object({ roleName: z.string().optional() }).strict(), request.body);
  const result = await provisionAccount(id, roleName, request.authenticatedUser?.id ?? null);
  created(response, 'Account provisioned successfully', result);
}

export async function resetPasswordHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const result = await resetAccountPassword(id, request.authenticatedUser?.id ?? null);
  ok(response, 'Password reset successfully', result);
}

export async function deactivateAccountHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  await deactivateAccount(id, request.authenticatedUser?.id ?? null);
  ok(response, 'Account deactivated', null);
}

export async function createTeacherAccountHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request, 'employeeId');
  const result = await provisionAccount(id, 'TEACHER', request.authenticatedUser?.id ?? null);
  created(response, 'Teacher account created', result);
}

export async function teacherAccountStatusHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request, 'employeeId');
  const { active } = parseBody(z.object({ active: z.boolean() }).strict(), request.body);
  await sequelize.transaction(async (transaction) => {
    const employee = await HrEmployee.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!employee || !employee.userId) throw new HrError('Teacher account not found', 404);
    await sequelize.query(
      'UPDATE users SET is_active = :active, updated_at = NOW() WHERE id = :userId',
      { replacements: { active: active ? 1 : 0, userId: employee.userId }, type: QueryTypes.UPDATE, transaction }
    );
    await sequelize.query(
      'UPDATE teachers_user SET account_status = :status WHERE employee_id = :employeeId',
      { replacements: { status: active ? 'ACTIVE' : 'INACTIVE', employeeId: id }, type: QueryTypes.UPDATE, transaction }
    );
    if (!active) {
      await sequelize.query('DELETE FROM auth_sessions WHERE user_id = :userId', {
        replacements: { userId: employee.userId },
        type: QueryTypes.DELETE,
        transaction,
      });
    }
    await audit(
      request.authenticatedUser?.id ?? null,
      active ? 'HR_TEACHER_ACCOUNT_ACTIVATED' : 'HR_TEACHER_ACCOUNT_DEACTIVATED',
      'HrEmployee',
      id,
      { userId: employee.userId },
      transaction
    );
  });
  ok(response, active ? 'Teacher account activated' : 'Teacher account deactivated', { employeeId: id, active });
}

export async function rehireEmployeeHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(createEmployeeSchema, request.body);
  const result = await rehireEmployee(id, data, request.authenticatedUser?.id ?? null);
  created(response, 'Employee rehired successfully', result.employee, { warnings: result.warnings });
}
