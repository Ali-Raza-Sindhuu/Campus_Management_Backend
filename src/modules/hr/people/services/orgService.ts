import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { HrPosition, OrgOffice } from '../models/foundation.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

/** Returns how many active appointments exist for a position. Returns 0 until section 4 creates the table. */
export async function getFilledCount(positionId: number, transaction?: Transaction): Promise<number> {
  const exists = await sequelize.getQueryInterface().tableExists('hr_appointments');
  if (!exists) return 0;
  const [row] = await sequelize.query<{ n: number }>(
    "SELECT COUNT(*) AS n FROM hr_appointments WHERE position_id = :id AND status IN ('APPROVED','ACTIVE')",
    { replacements: { id: positionId }, type: QueryTypes.SELECT, transaction },
  );
  return Number(row?.n ?? 0);
}

export async function getPositionHeadcountSnapshot(
  positionId: number,
  authorizedHeadcount: number,
  transaction?: Transaction,
  excludeRequisitionId?: number,
): Promise<{ authorizedHeadcount: number; filledCount: number; reservedCount: number; availableHeadcount: number }> {
  const filledCount = await getFilledCount(positionId, transaction);
  const exclude = excludeRequisitionId ? ' AND r.id != :excludeRequisitionId' : '';
  const [reservation] = await sequelize.query<{ total: number }>(
    `SELECT COALESCE(SUM(GREATEST(r.requested_positions - (
       SELECT COUNT(*) FROM hr_candidates c WHERE c.requisition_id = r.id AND c.status = 'HIRED'
     ), 0)), 0) AS total
     FROM hr_requisitions r
     WHERE r.position_id = :positionId AND r.status IN ('SUBMITTED','APPROVED','OPEN')${exclude}`,
    {
      replacements: { positionId, ...(excludeRequisitionId ? { excludeRequisitionId } : {}) },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  const reservedCount = Number(reservation?.total ?? 0);
  return {
    authorizedHeadcount,
    filledCount,
    reservedCount,
    availableHeadcount: Math.max(authorizedHeadcount - filledCount - reservedCount, 0),
  };
}

export async function checkGradeInUse(gradeId: number): Promise<void> {
  const [inDes] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_designations WHERE default_grade_id = :id', { replacements: { id: gradeId }, type: QueryTypes.SELECT });
  if (Number(inDes?.n) > 0) throw new HrError('Grade is in use by one or more designations', 409);
  const [inPos] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_positions WHERE grade_id = :id', { replacements: { id: gradeId }, type: QueryTypes.SELECT });
  if (Number(inPos?.n) > 0) throw new HrError('Grade is in use by one or more positions', 409);
  const empTableExists = await sequelize.getQueryInterface().tableExists('hr_appointments');
  if (empTableExists) {
    const [inApt] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_appointments WHERE grade_id = :id AND status NOT IN (\'CANCELLED\',\'ENDED\')', { replacements: { id: gradeId }, type: QueryTypes.SELECT });
    if (Number(inApt?.n) > 0) throw new HrError('Grade is referenced by active appointments', 409);
  }
}

export async function checkDesignationInUse(designationId: number): Promise<void> {
  const [inPos] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_positions WHERE designation_id = :id', { replacements: { id: designationId }, type: QueryTypes.SELECT });
  if (Number(inPos?.n) > 0) throw new HrError('Designation is in use by one or more positions', 409);
  const empTableExists = await sequelize.getQueryInterface().tableExists('hr_appointments');
  if (empTableExists) {
    const [inApt] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_appointments WHERE designation_id = :id AND status NOT IN (\'CANCELLED\',\'ENDED\')', { replacements: { id: designationId }, type: QueryTypes.SELECT });
    if (Number(inApt?.n) > 0) throw new HrError('Designation is referenced by active appointments', 409);
  }
}

export async function checkOfficeInUse(officeId: number): Promise<void> {
  const [inPos] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_positions WHERE office_id = :id', { replacements: { id: officeId }, type: QueryTypes.SELECT });
  if (Number(inPos?.n) > 0) throw new HrError('Office is in use by one or more positions', 409);
  const empTableExists = await sequelize.getQueryInterface().tableExists('hr_employees');
  if (empTableExists) {
    const [inEmp] = await sequelize.query<{ n: number }>('SELECT COUNT(*) AS n FROM hr_employees WHERE primary_office_id = :id AND status NOT IN (\'SEPARATED\',\'RETIRED\',\'ARCHIVED\')', { replacements: { id: officeId }, type: QueryTypes.SELECT });
    if (Number(inEmp?.n) > 0) throw new HrError('Office has active employees assigned to it', 409);
  }
}

export async function validatePositionOwner(position: { departmentId?: number | null; academicUnitId?: number | null; officeId?: number | null }): Promise<void> {
  if (!position.departmentId && !position.academicUnitId && !position.officeId) {
    throw new HrError('A position must belong to at least one of: department, academic unit, or office', 400);
  }
}

export async function getOrgTree(): Promise<unknown> {
  const [units] = await Promise.all([
    sequelize.query<{ id: number; name: string; code: string; parent_id: number | null }>(
      'SELECT id, name, code, parent_id FROM academic_units ORDER BY name',
      { type: QueryTypes.SELECT },
    ).catch(() => []),
  ]);
  const [departments] = await Promise.all([
    sequelize.query<{ id: number; name: string; code: string; academic_unit_id: number | null }>(
      'SELECT id, name, code, academic_unit_id FROM departments ORDER BY name',
      { type: QueryTypes.SELECT },
    ).catch(() => []),
  ]);
  const offices = await OrgOffice.findAll({ where: { isActive: true }, order: [['name', 'ASC']] });
  const positions = await HrPosition.findAll({ where: { status: 'APPROVED' }, order: [['code', 'ASC']] });
  const positionsByDept: Record<number, unknown[]> = {};
  const positionsByUnit: Record<number, unknown[]> = {};
  const positionsByOffice: Record<number, unknown[]> = {};
  for (const pos of positions) {
    const headcount = await getPositionHeadcountSnapshot(
      Number(pos.id),
      Number(pos.sanctionedHeadcount ?? 0),
    );
    const p = { ...pos.toJSON(), ...headcount };
    if (pos.departmentId) { (positionsByDept[pos.departmentId as number] ??= []).push(p); }
    if (pos.academicUnitId) { (positionsByUnit[pos.academicUnitId as number] ??= []).push(p); }
    if (pos.officeId) { (positionsByOffice[pos.officeId as number] ??= []).push(p); }
  }
  const deptList = departments.map((d) => ({ ...d, positions: positionsByDept[d.id] ?? [] }));
  const unitList = units.map((u) => ({ ...u, departments: deptList.filter((d) => d.academic_unit_id === u.id), positions: positionsByUnit[u.id] ?? [] }));
  const officeList = offices.map((o) => ({ ...o.toJSON(), positions: positionsByOffice[o.id as number] ?? [] }));
  return { academicUnits: unitList, standaloneOffices: officeList };
}
