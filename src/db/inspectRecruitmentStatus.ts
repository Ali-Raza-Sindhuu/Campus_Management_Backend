import { QueryTypes } from 'sequelize';
import { sequelize } from './connection.js';

async function main(): Promise<void> {
  try {
    const database = await sequelize.query<{ databaseName: string | null }>(
      'SELECT DATABASE() AS databaseName',
      { type: QueryTypes.SELECT },
    );
    const position = await sequelize.query(
      `SELECT p.id, p.code, p.status, p.enforcement_mode AS enforcementMode,
              p.sanctioned_headcount AS authorizedHeadcount,
              des.code AS designationCode, des.title AS designationTitle,
              g.code AS gradeCode, g.name AS gradeName,
              d.code AS departmentCode, d.name AS departmentName,
              au.code AS facultyCode, au.name AS facultyName,
              (SELECT COUNT(*) FROM hr_appointments a
               WHERE a.position_id=p.id AND a.status IN ('APPROVED','ACTIVE')) AS filledHeadcount
       FROM hr_positions p
       LEFT JOIN hr_designations des ON des.id=p.designation_id
       LEFT JOIN hr_grades g ON g.id=p.grade_id
       LEFT JOIN departments d ON d.id=p.department_id
       LEFT JOIN academic_units au ON au.id=p.academic_unit_id
       WHERE p.code='POS-001'`,
      { type: QueryTypes.SELECT },
    );
    const approvers = await sequelize.query(
      `SELECT r.name AS roleName, u.id AS userId, u.name, u.email, u.is_active AS isActive,
              e.employee_number AS employeeNumber, e.id AS employeeId
       FROM users u
       JOIN roles r ON r.id=u.role_id
       LEFT JOIN hr_employees e ON e.user_id=u.id
       WHERE r.name IN ('DEPARTMENT_HEAD','DEAN','HR_MANAGER','SUPER_ADMIN','HR_OFFICER')
       ORDER BY r.name,u.id`,
      { type: QueryTypes.SELECT },
    );
    const chain = await sequelize.query(
      `SELECT id, scope_type AS scopeType, scope_id AS scopeId, stage_no AS stageNo,
              role_name AS roleName, is_active AS isActive
       FROM hr_requisition_approval_chains
       ORDER BY scope_type, scope_id, stage_no`,
      { type: QueryTypes.SELECT },
    );
    const requisitions = await sequelize.query(
      `SELECT r.id, r.requisition_number AS requisitionNumber, r.status,
              r.requested_positions AS requestedPositions, r.position_id AS positionId,
              r.current_approval_stage AS currentApprovalStage,
              r.current_approver_user_id AS currentApproverUserId,
              r.approval_block_reason AS approvalBlockReason
       FROM hr_requisitions r
       ORDER BY r.id DESC LIMIT 20`,
      { type: QueryTypes.SELECT },
    );
    console.log(JSON.stringify({ database, position, approvers, chain, requisitions }, null, 2));
  } finally {
    await sequelize.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
