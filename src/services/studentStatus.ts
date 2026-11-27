import type { Transaction } from 'sequelize';
import { StudentStatus } from '../models/studentSIS.js';

export type StudentStatusValue = 'ACTIVE' | 'FROZEN' | 'ON_LEAVE' | 'WITHDRAWN' | 'DISMISSED' | 'GRADUATED';

export async function getStudentStatus(studentUserId: number, transaction?: Transaction): Promise<StudentStatusValue | null> {
  const status = await StudentStatus.findOne({ where: { studentUserId }, transaction });
  return status?.status ?? null;
}
