import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  HrSalaryComponent,
  HrSalaryStructure,
  HrCompensation,
  HrLoan,
  HrPayrollPeriod,
  HrPayrollRunEmployee,
  HrPayslip,
  HrStatutoryRuleSet,
} from '../models/payroll.js';
import { calculatePayrollRun, lockPayrollRun } from '../services/payrollService.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { audit } from '../../../../services/hr/audit.js';

// ---- SALARY COMPONENTS ----
export async function listComponentsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrSalaryComponent.findAll({ order: [['displayOrder', 'ASC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createComponentHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      name: z.string().min(1).max(120),
      componentType: z.enum(['EARNING', 'DEDUCTION', 'EMPLOYER_CONTRIBUTION']),
      calcType: z.enum(['FIXED', 'PERCENT_OF_COMPONENT', 'FORMULA', 'HOURLY', 'PER_CREDIT_HOUR']).optional(),
      percent: z.number().min(0).max(100).optional(),
      isTaxable: z.boolean().optional(),
    }).strict(),
    request.body
  );

  const comp = await HrSalaryComponent.create(data);
  created(response, 'Salary component created', comp.toJSON());
}

// ---- SALARY STRUCTURES ----
export async function listStructuresHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrSalaryStructure.findAll();
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function listStatutoryRulesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrStatutoryRuleSet.findAll({ order: [['effectiveFrom', 'DESC']] });
  ok(response, 'OK', rows.map((row) => row.toJSON()));
}

export async function createStatutoryRuleHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(z.object({
    ruleType: z.enum(['INCOME_TAX', 'SOCIAL_SECURITY', 'EOBI', 'PROVIDENT_FUND', 'GRATUITY', 'MINIMUM_WAGE']),
    name: z.string().trim().min(1).max(150),
    effectiveFrom: z.string().date(),
    effectiveUntil: z.string().date().nullable().optional(),
    status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
    enforcementMode: z.enum(['ADVISORY', 'STRICT']).optional(),
    sourceNote: z.string().max(2000).nullable().optional(),
    config: z.record(z.string(), z.unknown()),
  }).strict(), request.body);
  const row = await HrStatutoryRuleSet.create(data);
  await audit(request.authenticatedUser?.id ?? null, 'HR_STATUTORY_RULE_CREATED', 'HrStatutoryRuleSet', row.id as number, { ruleType: data.ruleType, effectiveFrom: data.effectiveFrom });
  created(response, 'Statutory rule created', row.toJSON());
}

// ---- COMPENSATIONS ----
export async function getCompensationHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const comp = await HrCompensation.findOne({
    where: { employeeId, status: 'APPROVED' },
    order: [['effectiveFrom', 'DESC']],
  });
  ok(response, 'OK', comp ? comp.toJSON() : null);
}

export async function createCompensationHandler(request: Request, response: Response): Promise<void> {
  const employeeId = paramId(request);
  const data = parseBody(
    z.object({
      basicAmount: z.number().positive(),
      currency: z.string().length(3).optional(),
      effectiveFrom: z.string().date(),
      structureId: z.number().int().positive().optional(),
    }).strict(),
    request.body
  );

  const comp = await HrCompensation.create({
    ...data,
    employeeId,
    status: 'APPROVED',
    createdBy: request.authenticatedUser?.id ?? null,
  });

  created(response, 'Compensation configured', comp.toJSON());
}

// ---- LOANS ----
export async function listLoansHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  const where: Record<string, any> = {};
  if (employeeId) where.employeeId = employeeId;
  const rows = await HrLoan.findAll({ where });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createLoanHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      employeeId: z.number().int().positive(),
      loanType: z.enum(['LOAN', 'ADVANCE']),
      principal: z.number().positive(),
      installments: z.number().int().min(1),
      startPeriod: z.string(),
    }).strict(),
    request.body
  );

  const loan = await HrLoan.create({
    ...data,
    balance: data.principal,
    status: 'ACTIVE',
    approvedBy: request.authenticatedUser?.id ?? null,
  });

  created(response, 'Loan approved and active', loan.toJSON());
}

// ---- PAYROLL PERIODS & RUNS ----
export async function listPeriodsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await HrPayrollPeriod.findAll({ order: [['periodStart', 'DESC']] });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createPeriodHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(40),
      periodStart: z.string().date(),
      periodEnd: z.string().date(),
      payDate: z.string().date(),
    }).strict(),
    request.body
  );

  const period = await HrPayrollPeriod.create(data);
  created(response, 'Payroll period created', period.toJSON());
}

export async function calculateRunHandler(request: Request, response: Response): Promise<void> {
  const periodId = paramId(request, 'periodId');
  const result = await calculatePayrollRun(periodId, request.authenticatedUser?.id ?? null);
  ok(response, 'Payroll calculated', result);
}

export async function lockRunHandler(request: Request, response: Response): Promise<void> {
  const runId = paramId(request, 'runId');
  const result = await lockPayrollRun(runId, request.authenticatedUser?.id ?? null);
  ok(response, 'Payroll run locked & payslips generated', result);
}

// ---- PAYSLIPS ----
export async function listPayslipsHandler(request: Request, response: Response): Promise<void> {
  const employeeId = request.query.employeeId ? Number(request.query.employeeId) : undefined;
  if (!employeeId) throw new HrError('employeeId query param is required', 400);

  const runEmployees = await HrPayrollRunEmployee.findAll({ where: { employeeId } });
  const ids = runEmployees.map((re) => re.id as number);
  const payslips = await HrPayslip.findAll({ where: { runEmployeeId: ids } });

  ok(response, 'OK', payslips.map((p) => p.toJSON()));
}
