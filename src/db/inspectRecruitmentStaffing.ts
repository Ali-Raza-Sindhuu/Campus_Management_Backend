import { QueryTypes } from 'sequelize';
import { sequelize } from './connection.js';

async function main(): Promise<void> {
  try {
    const database = await sequelize.query<{ databaseName: string | null }>(
      'SELECT DATABASE() AS databaseName',
      { type: QueryTypes.SELECT },
    );
    const organization = await sequelize.query(
      `SELECT d.id AS departmentId, d.code AS departmentCode, d.name AS departmentName,
              d.academic_unit_id AS facultyId, au.code AS facultyCode, au.name AS facultyName
       FROM departments d
       LEFT JOIN academic_units au ON au.id = d.academic_unit_id
       WHERE d.code = :departmentCode`,
      { replacements: { departmentCode: 'CSE' }, type: QueryTypes.SELECT },
    );
    const positions = await sequelize.query(
      `SELECT p.id AS positionId, p.code AS positionCode, p.status AS positionStatus,
              p.sanctioned_headcount AS authorizedHeadcount, p.enforcement_mode AS enforcementMode,
              d.code AS departmentCode, d.name AS departmentName,
              au.code AS facultyCode, au.name AS facultyName,
              des.id AS designationId, des.code AS designationCode, des.title AS designationTitle,
              g.id AS gradeId, g.code AS gradeCode,
              SUM(CASE WHEN a.status NOT IN ('ENDED', 'CANCELLED') THEN 1 ELSE 0 END) AS appointmentsCount,
              SUM(CASE WHEN a.status = 'ACTIVE' THEN 1 ELSE 0 END) AS activeAppointmentsCount
       FROM hr_positions p
       LEFT JOIN departments d ON d.id = p.department_id
       LEFT JOIN academic_units au ON au.id = COALESCE(p.academic_unit_id, d.academic_unit_id)
       LEFT JOIN hr_designations des ON des.id = p.designation_id
       LEFT JOIN hr_grades g ON g.id = p.grade_id
       LEFT JOIN hr_appointments a ON a.position_id = p.id
       WHERE p.code = :positionCode OR (d.code = :departmentCode AND des.code = :designationCode)
       GROUP BY p.id`,
      {
        replacements: { positionCode: 'POS-001', departmentCode: 'CSE', designationCode: 'AC-FAC-01' },
        type: QueryTypes.SELECT,
      },
    );
    const designations = await sequelize.query(
      'SELECT id, code, title, default_grade_id AS defaultGradeId, is_active AS isActive FROM hr_designations WHERE code = :code',
      { replacements: { code: 'AC-FAC-01' }, type: QueryTypes.SELECT },
    );
    const grades = await sequelize.query(
      'SELECT id, code, name, category, is_active AS isActive FROM hr_grades WHERE code = :code OR name LIKE :gradeName',
      { replacements: { code: 'BPS-19', gradeName: '%19%' }, type: QueryTypes.SELECT },
    );
    const designationsInDepartment = await sequelize.query(
      `SELECT des.id, des.code, des.title, p.id AS positionId, p.code AS positionCode,
              p.sanctioned_headcount AS authorizedHeadcount, p.enforcement_mode AS enforcementMode,
              COUNT(CASE WHEN a.status = 'ACTIVE' THEN 1 END) AS activeAppointments
       FROM departments d
       LEFT JOIN hr_positions p ON p.department_id = d.id
       LEFT JOIN hr_designations des ON des.id = p.designation_id
       LEFT JOIN hr_appointments a ON a.position_id = p.id
       WHERE d.code = :departmentCode
       GROUP BY des.id, p.id
       ORDER BY p.code`,
      { replacements: { departmentCode: 'CSE' }, type: QueryTypes.SELECT },
    );
    const designationCatalog = await sequelize.query(
      'SELECT id, code, title, academic_rank AS academicRank, default_grade_id AS defaultGradeId, is_active AS isActive FROM hr_designations ORDER BY code',
      { type: QueryTypes.SELECT },
    );
    const appointmentsByStatus = await sequelize.query(
      `SELECT a.status, COUNT(*) AS count
       FROM hr_appointments a
       JOIN hr_positions p ON p.id = a.position_id
       JOIN departments d ON d.id = p.department_id
       WHERE d.code = :departmentCode
       GROUP BY a.status`,
      { replacements: { departmentCode: 'CSE' }, type: QueryTypes.SELECT },
    );
    const employeeTotals = await sequelize.query(
      `SELECT COUNT(DISTINCT e.id) AS employeeCount,
              COUNT(DISTINCT a.id) AS appointmentCount,
              SUM(CASE WHEN a.status = 'ACTIVE' THEN 1 ELSE 0 END) AS activeAppointmentCount
       FROM hr_employees e
       LEFT JOIN hr_appointments a ON a.employee_id = e.id AND a.position_id IN (
         SELECT p.id FROM hr_positions p
         LEFT JOIN departments d ON d.id = p.department_id
         LEFT JOIN hr_designations des ON des.id = p.designation_id
         WHERE d.code = :departmentCode AND des.code = :designationCode
       )
       WHERE e.primary_department_id = (SELECT id FROM departments WHERE code = :departmentCode)`,
      { replacements: { departmentCode: 'CSE', designationCode: 'AC-FAC-01' }, type: QueryTypes.SELECT },
    );
    const activeRequesterRoles = await sequelize.query(
      `SELECT r.name AS roleName, COUNT(*) AS activeUsers
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.is_active = 1 AND r.name IN ('SUPER_ADMIN', 'ADMIN', 'HR_OFFICER')
       GROUP BY r.name
       ORDER BY r.name`,
      { type: QueryTypes.SELECT },
    );
    console.log(JSON.stringify({ database, organization, positions, designations, grades, designationsInDepartment, designationCatalog, appointmentsByStatus, employeeTotals, activeRequesterRoles }, null, 2));
  } finally {
    await sequelize.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
