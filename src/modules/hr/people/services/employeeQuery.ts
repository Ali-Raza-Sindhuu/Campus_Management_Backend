import { Op, type WhereOptions } from 'sequelize';
import { HrEmployee, HrEmployeeCondition } from '../models/employee.js';
import { employeeScopeWhere, type HrScope } from '../../../../services/hr/scope.js';
import { maskCnic, maskPassport } from '../../access/services/privacy.js';

export interface EmployeeFilterQuery {
  search?: string;
  category?: string;
  employmentType?: string;
  status?: string;
  departmentId?: number;
  officeId?: number;
  limit?: number;
  offset?: number;
}

export async function listEmployeesScoped(
  filters: EmployeeFilterQuery,
  scope: HrScope,
  unmaskedIdentity = false
): Promise<{ rows: any[]; count: number }> {
  const ands: WhereOptions[] = [];

  const scopeWhere = employeeScopeWhere(scope);
  if (scopeWhere) ands.push(scopeWhere);

  if (filters.search) {
    const s = `%${filters.search.trim()}%`;
    ands.push({
      [Op.or]: [
        { fullName: { [Op.like]: s } },
        { employeeNumber: { [Op.like]: s } },
        { cnic: { [Op.like]: s } },
      ],
    });
  }
  if (filters.category) ands.push({ category: filters.category });
  if (filters.employmentType) ands.push({ employmentType: filters.employmentType });
  if (filters.status) ands.push({ status: filters.status });
  if (filters.departmentId) ands.push({ primaryDepartmentId: filters.departmentId });
  if (filters.officeId) ands.push({ primaryOfficeId: filters.officeId });

  const where: WhereOptions = ands.length ? { [Op.and]: ands } : {};

  const { rows, count } = await HrEmployee.findAndCountAll({
    where,
    limit: filters.limit ?? 25,
    offset: filters.offset ?? 0,
    order: [['createdAt', 'DESC']],
  });

  const formatted = rows.map((r) => {
    const item = r.toJSON() as Record<string, any>;
    if (!unmaskedIdentity) {
      if (item.cnic) item.cnic = maskCnic(item.cnic);
      if (item.passportNumber) item.passportNumber = maskPassport(item.passportNumber);
    }
    delete item.cnicActiveKey;
    return item;
  });

  return { rows: formatted, count };
}

export async function getEmployeeBlockers(
  employeeId: number,
  stage: 'ACTIVATION' | 'TEACHING_ASSIGNMENT' | 'PAYROLL'
): Promise<{ blocked: boolean; blockers: any[] }> {
  const pending = await HrEmployeeCondition.findAll({
    where: {
      employeeId,
      requiredBefore: stage,
      status: { [Op.in]: ['PENDING', 'SUBMITTED', 'FAILED', 'EXPIRED'] },
    },
  });

  return {
    blocked: pending.length > 0,
    blockers: pending.map((p) => p.toJSON()),
  };
}
