import { Op } from 'sequelize';
import { hrSequelize as sequelize } from '../../db/hrConnection.js';
import { HrEmployee } from '../../models/hr/employee.js';

// ---- HEADCOUNT REPORT ----
export interface HeadcountFilters {
  deptId?: number;
  categoryId?: number;
  status?: string;
}

export async function getHeadcountReport(filters: HeadcountFilters): Promise<unknown> {
  const where: Record<string, unknown> = {};
  if (filters.status) where['status'] = filters.status;
  if (filters.deptId) where['deptId'] = filters.deptId;
  if (filters.categoryId) where['categoryId'] = filters.categoryId;

  const rows = await HrEmployee.findAll({
    where,
    attributes: [
      'status',
      'deptId',
      'categoryId',
      [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
    ],
    group: ['status', 'deptId', 'categoryId'],
    raw: true,
  });

  const total = await HrEmployee.count({ where });
  return { total, breakdown: rows };
}

// ---- STAFFING ANALYSIS ----
export async function getStaffingAnalysis(deptId?: number): Promise<unknown> {
  const where: Record<string, unknown> = { status: 'ACTIVE' };
  if (deptId) where['deptId'] = deptId;

  const total = await HrEmployee.count({ where });
  const byCategory = await HrEmployee.findAll({
    where,
    attributes: ['categoryId', [sequelize.fn('COUNT', sequelize.col('id')), 'count']],
    group: ['categoryId'],
    raw: true,
  });

  return { total, byCategory };
}

// ---- PAYROLL SUMMARY REPORT ----
export async function getPayrollSummaryReport(periodId: number): Promise<unknown> {
  const [results] = await sequelize.query(`
    SELECT e.dept_id AS deptId,
           SUM(ps.gross_salary) AS totalGross,
           SUM(ps.net_salary) AS totalNet,
           SUM(ps.total_deductions) AS totalDeductions,
           COUNT(ps.id) AS employeeCount
    FROM hr_payslips ps
    JOIN hr_employees e ON e.id = ps.employee_id
    WHERE ps.period_id = :periodId
    GROUP BY e.dept_id
  `, { replacements: { periodId } });
  return results;
}

// ---- LEAVE REPORT ----
export interface LeaveFilters {
  employeeId?: number;
  leaveTypeId?: number;
  year?: number;
}

export async function getLeaveReport(filters: LeaveFilters): Promise<unknown> {
  const conditions: string[] = [];
  const replacements: Record<string, unknown> = {};

  if (filters.employeeId) { conditions.push('lb.employee_id = :employeeId'); replacements['employeeId'] = filters.employeeId; }
  if (filters.leaveTypeId) { conditions.push('lb.leave_type_id = :leaveTypeId'); replacements['leaveTypeId'] = filters.leaveTypeId; }
  if (filters.year) { conditions.push('lb.year = :year'); replacements['year'] = filters.year; }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [results] = await sequelize.query(`
    SELECT lb.employee_id AS employeeId,
           lt.name AS leaveType,
           lb.entitled, lb.used, lb.carried, lb.adjusted,
           (lb.entitled + lb.carried + lb.adjusted - lb.used) AS remaining
    FROM hr_leave_balances lb
    JOIN hr_leave_types lt ON lt.id = lb.leave_type_id
    ${whereClause}
    ORDER BY lb.employee_id, lb.leave_type_id
  `, { replacements });
  return results;
}

// ---- WORKLOAD REPORT ----
export async function getWorkloadReport(semesterId: number): Promise<unknown> {
  const [results] = await sequelize.query(`
    SELECT ta.employee_id AS employeeId,
           e.emp_number AS empNumber,
           SUM(ta.credit_hours) AS totalCredits,
           COUNT(ta.id) AS courseCount
    FROM hr_teaching_assignments ta
    JOIN hr_employees e ON e.id = ta.employee_id
    WHERE ta.semester_id = :semesterId AND ta.status NOT IN ('CANCELLED')
    GROUP BY ta.employee_id, e.emp_number
    ORDER BY totalCredits DESC
  `, { replacements: { semesterId } });
  return results;
}

// ---- SAVED REPORTS CRUD ----
interface SavedReport {
  id: number;
  code: string;
  name: string;
  queryType: string;
  params: unknown;
  lastRunAt: Date | null;
  createdBy: number | null;
}

export async function listSavedReports(): Promise<SavedReport[]> {
  const [rows] = await sequelize.query('SELECT * FROM hr_saved_reports ORDER BY name');
  return rows as SavedReport[];
}

export async function createSavedReport(data: Omit<SavedReport, 'id' | 'lastRunAt'>): Promise<SavedReport> {
  const [result, metadata] = await sequelize.query(
    'INSERT INTO hr_saved_reports (code, name, query_type, params, created_by, created_at, updated_at) VALUES (:code, :name, :queryType, :params, :createdBy, NOW(), NOW())',
    { replacements: { ...data, params: JSON.stringify(data.params) } },
  );
  const insertResult = (value: unknown): number | null => {
    if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
    if (value && typeof value === 'object' && 'insertId' in value) {
      const insertId = (value as { insertId?: unknown }).insertId;
      return typeof insertId === 'number' && Number.isSafeInteger(insertId) ? insertId : null;
    }
    return null;
  };
  const id = insertResult(result) ?? insertResult(metadata);
  if (id == null) throw new Error('Saved report was created but its identifier was not returned by the database');
  const [rows] = await sequelize.query('SELECT * FROM hr_saved_reports WHERE id = :id', { replacements: { id } });
  const row = (rows as SavedReport[])[0];
  if (!row) throw new Error('Saved report was created but could not be loaded');
  return row;
}

export async function deleteSavedReport(id: number): Promise<void> {
  await sequelize.query('DELETE FROM hr_saved_reports WHERE id = :id', { replacements: { id } });
}

// suppress unused import warning (Op used for future complex filters)
void Op;
