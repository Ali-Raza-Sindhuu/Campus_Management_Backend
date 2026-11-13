import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, pageParams, paged, paramId, optionalQueryId, optionalQueryString, queryBool } from '../../lib/hrHttp.js';
import { createEmployee, changeEmployeeStatus, rehireEmployee } from '../../services/hr/employeeService.js';
import { listEmployeesScoped, getEmployeeBlockers } from '../../services/hr/employeeQuery.js';
import { provisionAccount, resetAccountPassword, deactivateAccount } from '../../services/hr/accountService.js';
import { encryptField, decryptField } from '../../services/hr/cryptoService.js';
import { maskBankAccount, maskCnic, maskPassport } from '../../services/hr/privacy.js';
import { logSensitiveAccess } from '../../services/hr/sensitiveAccess.js';
import { scopeAllows } from '../../services/hr/scope.js';
import { audit } from '../../services/hr/audit.js';
import { HrError } from '../../services/hr/hrErrors.js';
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
} from '../../models/hr/employee.js';
import { addDays, todayIso } from '../../services/hr/dates.js';
import { Op } from 'sequelize';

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

  ok(response, 'OK', json);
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
  await audit(request.authenticatedUser?.id ?? null, 'HR_EMPLOYEE_UPDATED', 'HrEmployee', employee.id as number, data);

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
  const rows = await HrEmployeeDocument.findAll({ where: { employeeId: id }, order: [['createdAt', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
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

export async function rehireEmployeeHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(createEmployeeSchema, request.body);
  const result = await rehireEmployee(id, data, request.authenticatedUser?.id ?? null);
  created(response, 'Employee rehired successfully', result.employee, { warnings: result.warnings });
}
