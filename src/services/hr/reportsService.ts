import { hrSequelize as sequelize } from '../../db/hrConnection.js';
import { Op } from 'sequelize';
import { HrSavedReport, HrNotificationRule, HrNotification } from '../../models/hr/reports.js';
import { HrEmployee } from '../../models/hr/employee.js';
import { HrError } from './hrErrors.js';

export const REPORT_KEYS = ['HEADCOUNT', 'STAFFING', 'PAYROLL_SUMMARY', 'LEAVE', 'WORKLOAD', 'RECRUITMENT_PROGRESS'] as const;
export type ReportKey = typeof REPORT_KEYS[number];

async function tableExists(name: string): Promise<boolean> {
  const qi = sequelize.getQueryInterface();
  const tables = await qi.showAllTables();
  return tables.map((t) => String(t).toLowerCase()).includes(name.toLowerCase());
}

async function tableHasColumn(table: string, column: string): Promise<boolean> {
  const qi = sequelize.getQueryInterface();
  const description = await qi.describeTable(table);
  return Object.keys(description).some((key) => key.toLowerCase() === column.toLowerCase());
}

// ---- SAVED REPORTS ----
export async function listSavedReports() {
  return HrSavedReport.findAll({ order: [['name', 'ASC']] });
}

export async function createSavedReport(data: {
  code: string;
  name: string;
  queryType: ReportKey;
  params?: Record<string, unknown> | null;
  createdBy?: number | null;
}) {
  const existing = await HrSavedReport.findOne({ where: { code: data.code } });
  if (existing) throw new HrError('A saved report with this code already exists', 409);
  return HrSavedReport.create({ ...data, params: data.params ?? null });
}

export async function getSavedReport(id: number) {
  const row = await HrSavedReport.findByPk(id);
  if (!row) throw new HrError('Saved report not found', 404);
  return row;
}

export async function updateSavedReport(
  id: number,
  data: Partial<{ name: string; params: Record<string, unknown> | null }>
) {
  const row = await getSavedReport(id);
  await row.update(data);
  return row;
}

export async function deleteSavedReport(id: number): Promise<void> {
  const row = await getSavedReport(id);
  await row.destroy();
}

// ---- REPORT CATALOGUE / EXECUTION ----
export interface ReportResult {
  key: ReportKey;
  available: boolean;
  reason?: string;
  rows: Record<string, unknown>[];
  generatedAt: string;
}

export async function runReport(key: ReportKey, filters: Record<string, unknown> = {}): Promise<ReportResult> {
  switch (key) {
    case 'HEADCOUNT':
      return runHeadcountReport(filters);
    case 'STAFFING':
      return runStaffingReport();
    case 'PAYROLL_SUMMARY':
      return runPayrollSummaryReport(filters);
    case 'LEAVE':
      return runLeaveReport();
    case 'WORKLOAD':
      return runWorkloadReport();
    case 'RECRUITMENT_PROGRESS':
      return runRecruitmentProgressReport();
    default:
      throw new HrError('Unknown report key', 400);
  }
}

async function runHeadcountReport(filters: Record<string, unknown>): Promise<ReportResult> {
  const generatedAt = new Date().toISOString();
  if (!(await tableExists('hr_employees'))) {
    return { key: 'HEADCOUNT', available: false, reason: 'hr_employees table not installed', rows: [], generatedAt };
  }
  const where: Record<string, unknown> = {};
  if (filters.departmentId) where.departmentId = filters.departmentId;
  if (filters.status) where.status = filters.status;
  const employees = (await HrEmployee.findAll({ where })) as any[];
  const byCategory = new Map<string, number>();
  for (const emp of employees) {
    const key = String(emp.employeeCategory ?? emp.category ?? 'UNKNOWN');
    byCategory.set(key, (byCategory.get(key) ?? 0) + 1);
  }
  const rows = [...byCategory.entries()].map(([category, count]) => ({ category, count }));
  return { key: 'HEADCOUNT', available: true, rows, generatedAt };
}

async function runStaffingReport(): Promise<ReportResult> {
  const generatedAt = new Date().toISOString();
  const hasNorms = await tableExists('hr_staffing_norms');
  const hasAdmissions = await tableExists('student_admission_records');
  if (!hasNorms || !hasAdmissions) {
    return {
      key: 'STAFFING',
      available: false,
      reason: 'NOT_CONFIGURED: staffing norms or admission data not available',
      rows: [],
      generatedAt,
    };
  }
  return { key: 'STAFFING', available: true, rows: [], generatedAt };
}

async function runPayrollSummaryReport(filters: Record<string, unknown>): Promise<ReportResult> {
  const generatedAt = new Date().toISOString();
  if (!(await tableExists('hr_payroll_runs')) || !(await tableExists('hr_payroll_run_employees'))) {
    return { key: 'PAYROLL_SUMMARY', available: false, reason: 'Payroll module not installed', rows: [], generatedAt };
  }
  const periodId = filters.periodId ? Number(filters.periodId) : undefined;
  const [rows] = await sequelize.query(
    `SELECT pe.run_id AS runId, SUM(pe.gross) AS totalGross, SUM(pe.net) AS totalNet,
            SUM(pe.total_deductions) AS totalDeductions, COUNT(*) AS employeeCount
     FROM hr_payroll_run_employees pe
     JOIN hr_payroll_runs r ON r.id = pe.run_id
     ${periodId ? 'WHERE r.period_id = :periodId' : ''}
     GROUP BY pe.run_id`,
    periodId ? { replacements: { periodId } } : undefined
  );
  return { key: 'PAYROLL_SUMMARY', available: true, rows: rows as Record<string, unknown>[], generatedAt };
}

async function runLeaveReport(): Promise<ReportResult> {
  const generatedAt = new Date().toISOString();
  if (!(await tableExists('hr_leave_ledger'))) {
    return { key: 'LEAVE', available: false, reason: 'Leave module not installed', rows: [], generatedAt };
  }
  const [rows] = await sequelize.query(
    `SELECT leave_type_id AS leaveTypeId, SUM(days) AS netDays FROM hr_leave_ledger GROUP BY leave_type_id`
  );
  return { key: 'LEAVE', available: true, rows: rows as Record<string, unknown>[], generatedAt };
}

async function runWorkloadReport(): Promise<ReportResult> {
  const generatedAt = new Date().toISOString();
  if (!(await tableExists('section_instructors'))) {
    return { key: 'WORKLOAD', available: false, reason: 'Teaching module not installed', rows: [], generatedAt };
  }
  const [rows] = await sequelize.query(
    `SELECT employee_id AS employeeId, SUM(credit_share) AS totalCreditShare
     FROM section_instructors WHERE status IN ('PLANNED','CONFIRMED') GROUP BY employee_id`
  );
  return { key: 'WORKLOAD', available: true, rows: rows as Record<string, unknown>[], generatedAt };
}

async function runRecruitmentProgressReport(): Promise<ReportResult> {
  const generatedAt = new Date().toISOString();
  if (!(await tableExists('hr_requisitions'))
    || !(await tableExists('hr_vacancies'))
    || !(await tableExists('hr_candidates'))) {
    return {
      key: 'RECRUITMENT_PROGRESS',
      available: false,
      reason: 'Recruitment lifecycle tables not installed',
      rows: [],
      generatedAt,
    };
  }
  const [rows] = await sequelize.query(
    `SELECT r.status AS requisitionStatus,
            COUNT(DISTINCT r.id) AS requisitionCount,
            COUNT(DISTINCT v.id) AS vacancyCount,
            COUNT(DISTINCT c.id) AS candidateCount,
            SUM(CASE WHEN c.status = 'SELECTED' THEN 1 ELSE 0 END) AS selectedCandidates,
            SUM(CASE WHEN c.status = 'OFFER_ACCEPTED' OR c.status = 'ONBOARDING' THEN 1 ELSE 0 END) AS acceptedOffers,
            SUM(CASE WHEN c.status = 'HIRED' THEN 1 ELSE 0 END) AS hiredCandidates
     FROM hr_requisitions r
     LEFT JOIN hr_vacancies v ON v.requisition_id = r.id
     LEFT JOIN hr_candidates c ON c.requisition_id = r.id
     GROUP BY r.status
     ORDER BY r.status`,
  );
  return { key: 'RECRUITMENT_PROGRESS', available: true, rows: rows as Record<string, unknown>[], generatedAt };
}

export async function runSavedReport(id: number): Promise<ReportResult> {
  const saved = await getSavedReport(id);
  const result = await runReport(saved.queryType as ReportKey, (saved.params as Record<string, unknown>) ?? {});
  await saved.update({ lastRunAt: new Date() });
  return result;
}

// ---- NOTIFICATION RULES ----
export async function listNotificationRules() {
  return HrNotificationRule.findAll({ order: [['code', 'ASC']] });
}

export async function createNotificationRule(data: {
  code: string;
  triggerType: string;
  threshold?: Record<string, unknown> | null;
  recipients: Record<string, unknown>;
  isActive?: boolean;
}) {
  const existing = await HrNotificationRule.findOne({ where: { code: data.code } });
  if (existing) throw new HrError('A notification rule with this code already exists', 409);
  return HrNotificationRule.create({ ...data, threshold: data.threshold ?? null, isActive: data.isActive ?? true });
}

export async function updateNotificationRule(
  id: number,
  data: Partial<{ threshold: Record<string, unknown> | null; recipients: Record<string, unknown>; isActive: boolean }>
) {
  const row = await HrNotificationRule.findByPk(id);
  if (!row) throw new HrError('Notification rule not found', 404);
  await row.update(data);
  return row;
}

// ---- NOTIFICATIONS ----
export async function listNotifications(filters: { userId: number; unreadOnly?: boolean }) {
  const employee = await HrEmployee.findOne({ where: { userId: filters.userId }, attributes: ['id'] });
  const where: Record<string | symbol, unknown> = {
    [Op.or]: [
      { userId: filters.userId },
      ...(employee ? [{ userId: null, employeeId: Number(employee.id) }] : []),
    ],
  };
  if (filters.unreadOnly) where.readAt = null;
  return HrNotification.findAll({ where, order: [['createdAt', 'DESC']] });
}

export async function markNotificationRead(id: number, userId: number) {
  const row = await HrNotification.findByPk(id);
  if (!row) throw new HrError('Notification not found', 404);
  const employee = await HrEmployee.findOne({ where: { userId }, attributes: ['id'] });
  const directlyAssigned = Number(row.userId) === userId;
  const legacyEmployeeNotification = row.userId == null && employee && Number(row.employeeId) === Number(employee.id);
  if (!directlyAssigned && !legacyEmployeeNotification) {
    throw new HrError('Notification not found', 404);
  }
  await row.update({ readAt: new Date() });
  return row;
}

async function createDeduped(
  employeeId: number | null,
  ruleId: number,
  message: string,
  severity: 'INFO' | 'WARNING' | 'CRITICAL'
): Promise<boolean> {
  const existing = await HrNotification.findOne({ where: { employeeId, ruleId, message } });
  if (existing) return false;
  await HrNotification.create({ employeeId, ruleId, message, severity, createdAt: new Date() });
  return true;
}

// ---- MAINTENANCE ----
export interface MaintenanceSummary {
  startedAt: string;
  finishedAt: string;
  rulesEvaluated: number;
  notificationsCreated: number;
  skippedRules: { ruleId: number; triggerType: string; reason: string }[];
}

const TRIGGER_TABLE_MAP: Record<string, { table: string; dateColumn: string; label: string; extraWhere?: string }> = {
  DOCUMENT_EXPIRY: { table: 'hr_employee_documents', dateColumn: 'expires_at', label: 'document is expiring' },
  CONTRACT_EXPIRY: {
    table: 'hr_contracts',
    dateColumn: 'end_date',
    label: 'contract is expiring',
    extraWhere: "status = 'ACTIVE'",
  },
  PROBATION_DEADLINE: {
    table: 'hr_probations',
    dateColumn: 'end_date',
    label: 'probation period ending',
    extraWhere: "status = 'RUNNING'",
  },
  TENURE_REVIEW_DUE: {
    table: 'hr_tenure_reviews',
    dateColumn: 'due_date',
    label: 'tenure review is due',
    extraWhere: "status = 'SCHEDULED'",
  },
};

export async function runHrMaintenance(): Promise<MaintenanceSummary> {
  const startedAt = new Date().toISOString();
  const rules = (await HrNotificationRule.findAll({ where: { isActive: true } })) as any[];
  let notificationsCreated = 0;
  const skippedRules: MaintenanceSummary['skippedRules'] = [];

  for (const rule of rules) {
    const triggerType = String(rule.triggerType);
    const thresholdDays = Number((rule.threshold as any)?.days ?? 30);

    if (triggerType === 'RETIREMENT_APPROACHING') {
      skippedRules.push({ ruleId: rule.id, triggerType, reason: 'Retirement date source not configured' });
      continue;
    }

    const mapping = TRIGGER_TABLE_MAP[triggerType];
    if (!mapping) {
      skippedRules.push({ ruleId: rule.id, triggerType, reason: 'Unknown trigger type' });
      continue;
    }

    try {
      notificationsCreated += await evaluateExpiry(mapping.table, mapping.dateColumn, rule, thresholdDays, mapping.label, mapping.extraWhere);
    } catch {
      skippedRules.push({ ruleId: rule.id, triggerType, reason: 'Underlying table not installed' });
    }
  }

  return { startedAt, finishedAt: new Date().toISOString(), rulesEvaluated: rules.length, notificationsCreated, skippedRules };
}

async function evaluateExpiry(
  table: string,
  dateColumn: string,
  rule: any,
  thresholdDays: number,
  label: string,
  extraWhere?: string
): Promise<number> {
  if (!(await tableExists(table))) throw new Error('table missing');
  const hasEmployeeColumn = await tableHasColumn(table, 'employee_id');
  const employeeSelect = hasEmployeeColumn ? 'employee_id' : 'NULL';

  const [rows] = await sequelize.query(
    `SELECT id, ${employeeSelect} AS employeeId, ${dateColumn} AS targetDate FROM ${table}
     WHERE ${dateColumn} IS NOT NULL
       AND ${dateColumn} <= DATE_ADD(CURDATE(), INTERVAL :days DAY)
       AND ${dateColumn} >= CURDATE()
       ${extraWhere ? `AND ${extraWhere}` : ''}`,
    { replacements: { days: thresholdDays } }
  );

  let created = 0;
  for (const row of rows as any[]) {
    const message = `${label} on ${row.targetDate}`;
    const didCreate = await createDeduped(row.employeeId ?? null, rule.id, message, 'WARNING');
    if (didCreate) created += 1;
  }
  return created;
}