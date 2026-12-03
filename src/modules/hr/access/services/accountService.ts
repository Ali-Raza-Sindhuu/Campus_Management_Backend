import { randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { HrEmployee } from '../../people/models/employee.js';
import { audit } from '../../../../services/hr/audit.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

export async function provisionAccount(
  employeeId: number,
  roleName: string | undefined,
  actorUserId: number | null,
  transaction?: Transaction
): Promise<{ user: { id: number; email: string; role: string }; temporaryPassword: string }> {
  const provision = async (t: Transaction) => {
    const employee = await HrEmployee.findByPk(employeeId, { transaction: t });
    if (!employee) throw new HrError('Employee not found', 404);

    if (employee.status === 'CANDIDATE') {
      throw new HrError('Cannot provision an account for an employee in CANDIDATE status', 409);
    }
    if (employee.userId) {
      throw new HrError('An account is already linked to this employee', 409);
    }

    if (roleName === 'TEACHER') {
      const [appointment] = await sequelize.query<{ id: number }>(
        `SELECT a.id
         FROM hr_appointments a
         JOIN hr_designations d ON d.id = a.designation_id AND d.is_teaching = 1
         WHERE a.employee_id = :employeeId
           AND a.status IN ('APPROVED', 'ACTIVE')
           AND a.start_date <= CURRENT_DATE()
           AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE())
         LIMIT 1`,
        { replacements: { employeeId }, type: QueryTypes.SELECT, transaction: t }
      );
      if (employee.status !== 'ACTIVE' || !appointment) {
        throw new HrError('Employee must have an active teaching appointment', 409);
      }
    }

    const email = employee.officialEmail || employee.personalEmail;
    if (!email) {
      throw new HrError('Employee must have an official or personal email to provision an account', 400);
    }

    const targetRoleName = roleName || (employee.category === 'FACULTY' ? 'FACULTY' : 'STAFF');
    const [role] = await sequelize.query<{ id: number; name: string }>(
      'SELECT id, name FROM roles WHERE name = :name',
      { replacements: { name: targetRoleName }, type: QueryTypes.SELECT, transaction: t }
    );
    if (!role) throw new HrError(`Role ${targetRoleName} not found`, 404);

    // Generate random secure temp password
    const temporaryPassword = `Tmp@${randomBytes(4).toString('hex')}#${randomBytes(2).toString('hex').toUpperCase()}`;
    const passwordHash = await hash(temporaryPassword, 12);

    const [userRes] = await sequelize.query(
      `INSERT INTO users (name, email, phone, password_hash, role_id, is_active, must_change_password, created_at, updated_at)
       VALUES (:name, :email, :phone, :passwordHash, :roleId, 1, 1, NOW(), NOW())`,
      {
        replacements: {
          name: employee.fullName,
          email: email.trim().toLowerCase(),
          phone: employee.personalPhone || null,
          passwordHash,
          roleId: role.id,
        },
        type: QueryTypes.INSERT,
        transaction: t,
      }
    );

    const userId = typeof userRes === 'number' ? userRes : (userRes as any)?.insertId;
    if (role.name === 'TEACHER') {
      await sequelize.query(
        `INSERT INTO teachers_user (user_id, employee_id, account_status)
         VALUES (:userId, :employeeId, 'ACTIVE')`,
        { replacements: { userId, employeeId }, type: QueryTypes.INSERT, transaction: t }
      );
    }
    await employee.update({ userId, updatedBy: actorUserId }, { transaction: t });

    await audit(actorUserId, 'HR_ACCOUNT_PROVISIONED', 'User', userId, { employeeId, role: role.name }, t);

    return {
      user: { id: userId, email, role: role.name },
      temporaryPassword,
    };
  };
  return transaction ? provision(transaction) : sequelize.transaction(provision);
}

export async function resetAccountPassword(
  employeeId: number,
  actorUserId: number | null
): Promise<{ temporaryPassword: string }> {
  return sequelize.transaction(async (t: Transaction) => {
    const employee = await HrEmployee.findByPk(employeeId, { transaction: t });
    if (!employee || !employee.userId) throw new HrError('Employee has no linked account', 404);

    const temporaryPassword = `Rst@${randomBytes(4).toString('hex')}#${randomBytes(2).toString('hex').toUpperCase()}`;
    const passwordHash = await hash(temporaryPassword, 12);

    await sequelize.query(
      'UPDATE users SET password_hash = :hash, must_change_password = 1, updated_at = NOW() WHERE id = :id',
      { replacements: { hash: passwordHash, id: employee.userId }, type: QueryTypes.UPDATE, transaction: t }
    );

    // Destroy current sessions
    await sequelize.query('DELETE FROM auth_sessions WHERE user_id = :id', {
      replacements: { id: employee.userId },
      type: QueryTypes.DELETE,
      transaction: t,
    });

    await audit(actorUserId, 'HR_ACCOUNT_PASSWORD_RESET', 'User', employee.userId, { employeeId }, t);

    return { temporaryPassword };
  });
}

export async function deactivateAccount(
  employeeId: number,
  actorUserId: number | null
): Promise<void> {
  return sequelize.transaction(async (t: Transaction) => {
    const employee = await HrEmployee.findByPk(employeeId, { transaction: t });
    if (!employee || !employee.userId) throw new HrError('Employee has no linked account', 404);

    await sequelize.query('UPDATE users SET is_active = 0, updated_at = NOW() WHERE id = :id', {
      replacements: { id: employee.userId },
      type: QueryTypes.UPDATE,
      transaction: t,
    });
    await sequelize.query('DELETE FROM auth_sessions WHERE user_id = :id', {
      replacements: { id: employee.userId },
      type: QueryTypes.DELETE,
      transaction: t,
    });

    await audit(actorUserId, 'HR_ACCOUNT_DEACTIVATED', 'User', employee.userId, { employeeId }, t);
  });
}
