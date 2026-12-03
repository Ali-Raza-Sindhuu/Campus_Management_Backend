import { Op, QueryTypes, type WhereOptions } from 'sequelize';
import { hrSequelize as sequelize } from '../../db/hrConnection.js';
import { ALL_SCOPE_ROLES, canonicalHrRoleName } from '../../constants/hrPermissions.js';
import { todayIso } from '../../modules/hr/people/services/dates.js';

/**
 * Data scoping. ALL: every employee. UNIT: a dean sees the academic units they head and the departments inside them.
 * DEPARTMENT: a department head sees the departments they head. SELF: only the user's own employee record.
 * Everyone can always see their own record.
 */
export interface HrScope { level: 'ALL' | 'UNIT' | 'DEPARTMENT' | 'SELF'; academicUnitIds: number[]; departmentIds: number[]; officeIds: number[]; employeeId: number | null }
export interface ScopeTarget { employeeId?: number | null; departmentId?: number | null; academicUnitId?: number | null; officeId?: number | null }

/** Pure: may the scope see a target? Unknown location with a non-ALL scope is denied unless it is the user's own record. */
export function scopeAllows(scope: HrScope, target: ScopeTarget): boolean {
  if (scope.level === 'ALL') return true;
  if (target.employeeId != null && scope.employeeId != null && target.employeeId === scope.employeeId) return true;
  if (scope.level === 'SELF') return false;
  if (target.departmentId != null && scope.departmentIds.includes(target.departmentId)) return true;
  if (scope.level === 'UNIT' && target.academicUnitId != null && scope.academicUnitIds.includes(target.academicUnitId)) return true;
  if (target.officeId != null && scope.officeIds.includes(target.officeId)) return true;
  return false;
}
export const isAllScope = (scope: HrScope): boolean => scope.level === 'ALL';

/** Sequelize where-fragment limiting hr_employees to a scope. Returns null for ALL. */
export function employeeScopeWhere(scope: HrScope): WhereOptions | null {
  if (scope.level === 'ALL') return null;
  const ors: WhereOptions[] = [];
  if (scope.employeeId != null) ors.push({ id: scope.employeeId });
  if (scope.departmentIds.length) ors.push({ primaryDepartmentId: { [Op.in]: scope.departmentIds } });
  if (scope.officeIds.length) ors.push({ primaryOfficeId: { [Op.in]: scope.officeIds } });
  return ors.length ? { [Op.or]: ors } : { id: 0 };
}

async function descendantUnits(rootIds: number[]): Promise<number[]> {
  const all = new Set(rootIds); let frontier = [...rootIds];
  while (frontier.length) {
    const rows = await sequelize.query<{ id: number }>('SELECT id FROM academic_units WHERE parent_id IN (:ids)', { replacements: { ids: frontier }, type: QueryTypes.SELECT });
    frontier = rows.map((row) => row.id).filter((id) => !all.has(id)); frontier.forEach((id) => all.add(id));
  }
  return [...all];
}

export async function resolveScope(userId: number, roleName: string): Promise<HrScope> {
  const [employee] = await sequelize.query<{ id: number }>('SELECT id FROM hr_employees WHERE user_id = :userId LIMIT 1', { replacements: { userId }, type: QueryTypes.SELECT }).catch(() => [] as { id: number }[]);
  const employeeId = employee?.id ?? null;
  if (ALL_SCOPE_ROLES.includes(roleName)) return { level: 'ALL', academicUnitIds: [], departmentIds: [], officeIds: [], employeeId };
  const canonicalRole = canonicalHrRoleName(roleName);
  const today = todayIso();
  const assignments = employeeId ? await sequelize.query<{ role_type: string; scope_type: string; scope_id: number }>("SELECT role_type, scope_type, scope_id FROM hr_role_assignments WHERE employee_id = :employeeId AND status = 'ACTIVE' AND start_date <= :today AND (end_date IS NULL OR end_date >= :today)", { replacements: { employeeId, today }, type: QueryTypes.SELECT }).catch(() => []) : [];
  if (canonicalRole === 'DEAN') {
    const headed = await sequelize.query<{ id: number }>('SELECT id FROM academic_units WHERE head_user_id = :userId', { replacements: { userId }, type: QueryTypes.SELECT });
    const roots = [...new Set([...headed.map((row) => row.id), ...assignments.filter((a) => a.role_type === 'DEAN' && a.scope_type === 'ACADEMIC_UNIT').map((a) => a.scope_id)])];
    const unitIds = roots.length ? await descendantUnits(roots) : [];
    const departments = unitIds.length ? await sequelize.query<{ id: number }>('SELECT id FROM departments WHERE academic_unit_id IN (:ids)', { replacements: { ids: unitIds }, type: QueryTypes.SELECT }) : [];
    return { level: 'UNIT', academicUnitIds: unitIds, departmentIds: departments.map((row) => row.id), officeIds: [], employeeId };
  }
  if (canonicalRole === 'DEPARTMENT_HEAD') {
    const headedDepartments = employeeId
      ? await sequelize.query<{ id: number }>('SELECT id FROM departments WHERE head_employee_id = :employeeId AND is_active = 1', { replacements: { employeeId }, type: QueryTypes.SELECT })
      : [];
    const departmentIds = [...new Set([
      ...assignments.filter((a) => a.role_type === 'HEAD_OF_DEPARTMENT' && a.scope_type === 'DEPARTMENT').map((a) => a.scope_id),
      ...headedDepartments.map((row) => row.id),
    ])];
    const officeIds = [...new Set(assignments.filter((a) => a.scope_type === 'OFFICE').map((a) => a.scope_id))];
    return { level: 'DEPARTMENT', academicUnitIds: [], departmentIds, officeIds, employeeId };
  }
  return { level: 'SELF', academicUnitIds: [], departmentIds: [], officeIds: [], employeeId };
}

/** Ids of employees a scope may see; null means everyone. Used by leave, attendance, appraisal and report queries. */
export async function visibleEmployeeIds(scope: HrScope): Promise<number[] | null> {
  if (scope.level === 'ALL') return null;
  const where = employeeScopeWhere(scope) as { id?: number; [key: symbol]: unknown } | null;
  const clauses: string[] = []; const replacements: Record<string, unknown> = {};
  if (scope.employeeId != null) { clauses.push('id = :employeeId'); replacements.employeeId = scope.employeeId; }
  if (scope.departmentIds.length) { clauses.push('primary_department_id IN (:departmentIds)'); replacements.departmentIds = scope.departmentIds; }
  if (scope.officeIds.length) { clauses.push('primary_office_id IN (:officeIds)'); replacements.officeIds = scope.officeIds; }
  void where; if (!clauses.length) return [];
  const rows = await sequelize.query<{ id: number }>(`SELECT id FROM hr_employees WHERE ${clauses.join(' OR ')}`, { replacements, type: QueryTypes.SELECT }); return rows.map((row) => row.id);
}
