import { QueryTypes, type Transaction } from 'sequelize';
import { StudentProfile, StudentsUser, User } from '../../../../models/index.js';
import { sequelize } from '../../../../db/connection.js';
import { StudentStatus, StudentStatusHistory, SisStudentCreationKey } from '../../../../models/studentSIS.js';
import { audit } from '../../../../services/admission/auditLog.js';

export type StudentCreatedFrom = 'ADMISSION' | 'IMPORT' | 'MANUAL';
const profileColumns = ['firstName', 'middleName', 'lastName', 'fatherName', 'dateOfBirth', 'gender', 'cnic', 'nationality', 'address', 'permanentAddress', 'personalPhone', 'personalEmail', 'currentAddress', 'createdFrom', 'notes'] as const;
function safeProfile(value: Partial<Pick<StudentProfile, typeof profileColumns[number]>> | undefined) { return Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => profileColumns.includes(key as typeof profileColumns[number]))); }

export type CreateStudentInput = {
  userId: number;
  idempotencyKey: string;
  createdFrom: StudentCreatedFrom;
  actorId: number | null;
  profile?: Partial<Pick<StudentProfile, 'firstName' | 'middleName' | 'lastName' | 'fatherName' | 'dateOfBirth' | 'gender' | 'cnic' | 'nationality' | 'address' | 'permanentAddress' | 'personalPhone' | 'personalEmail' | 'currentAddress' | 'createdFrom' | 'notes'>>;
  initialStatus?: 'ACTIVE' | 'FROZEN' | 'ON_LEAVE' | 'WITHDRAWN' | 'DISMISSED' | 'GRADUATED';
  statusReason?: string;
  transaction?: Transaction;
};

export async function create(input: CreateStudentInput): Promise<{ student: StudentsUser; profile: StudentProfile; status: StudentStatus; idempotent: boolean }> {
  if (!input.idempotencyKey.trim()) throw new Error('idempotencyKey is required');
  const run = async (transaction: Transaction) => {
    const existingKey = await SisStudentCreationKey.findOne({ where: { idempotencyKey: input.idempotencyKey }, transaction, lock: transaction.LOCK.UPDATE });
    if (existingKey) {
      const student = await StudentsUser.findOne({ where: { userId: existingKey.studentUserId }, transaction, lock: transaction.LOCK.UPDATE });
      const profile = await StudentProfile.findOne({ where: { userId: existingKey.studentUserId }, transaction });
      const status = await StudentStatus.findOne({ where: { studentUserId: existingKey.studentUserId }, transaction });
      if (!student || !profile || !status) throw new Error('Student creation idempotency record is incomplete');
      return { student, profile, status, idempotent: true };
    }
    const user = await User.findByPk(input.userId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) throw new Error('Student user not found');
    const student = await StudentsUser.findOne({ where: { userId: input.userId }, transaction, lock: transaction.LOCK.UPDATE })
      ?? await StudentsUser.create({ userId: input.userId, accountStatus: 'ACTIVE' }, { transaction });
    const safe = safeProfile(input.profile);
    const profile = await StudentProfile.findOne({ where: { userId: input.userId }, transaction, lock: transaction.LOCK.UPDATE })
      ?? await StudentProfile.create({ userId: input.userId, createdFrom: input.createdFrom, ...safe }, { transaction });
    if (Object.keys(safe).length) await profile.update({ ...safe, createdFrom: input.createdFrom }, { transaction });
    const statusValue = input.initialStatus ?? 'ACTIVE';
    const reason = input.statusReason ?? 'Student record created';
    let status = await StudentStatus.findOne({ where: { studentUserId: input.userId }, transaction, lock: transaction.LOCK.UPDATE });
    const statusCreated = !status;
    if (!status) status = await StudentStatus.create({ studentUserId: input.userId, status: statusValue, reason, version: 0, changedBy: input.actorId }, { transaction });
    if (statusCreated) await StudentStatusHistory.create({ studentUserId: input.userId, previousStatus: null, newStatus: statusValue, reason, changedBy: input.actorId, changedAt: new Date() }, { transaction });
    await SisStudentCreationKey.create({ idempotencyKey: input.idempotencyKey, studentUserId: input.userId, createdFrom: input.createdFrom }, { transaction });
    await audit(input.actorId, 'SIS_STUDENT_CREATED', 'StudentProfile', profile.id, { createdFrom: input.createdFrom, idempotencyKey: input.idempotencyKey }, transaction);
    return { student, profile, status, idempotent: false };
  };
  return input.transaction ? run(input.transaction) : sequelize.transaction(run);
}

export async function updateStudent(input: { studentUserId: number; actorId: number | null; changes: Partial<Record<string, unknown>>; version: number; transaction?: Transaction }): Promise<StudentProfile> {
  const run = async (transaction: Transaction) => {
    const profile = await StudentProfile.findOne({ where: { userId: input.studentUserId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!profile) throw new Error('Student profile not found');
    if (profile.version !== input.version) { const error = new Error('The student record was changed by someone else'); (error as Error & { status?: number }).status = 409; throw error; }
    const before = profile.toJSON();
    await profile.update({ ...input.changes, version: profile.version + 1 }, { transaction });
    const after = profile.toJSON();
    const changedFields = Object.keys(input.changes).reduce<Record<string, { oldValue: unknown; newValue: unknown }>>((result, field) => { if (before[field] !== after[field]) result[field] = { oldValue: before[field], newValue: after[field] }; return result; }, {});
    await audit(input.actorId, 'SIS_STUDENT_UPDATED', 'StudentProfile', profile.id, { changedFields }, transaction);
    return profile;
  };
  return input.transaction ? run(input.transaction) : sequelize.transaction(run);
}

export async function relatedCounts(studentUserId: number, transaction?: Transaction): Promise<{ registrations: number; payments: number; results: number }> {
  const [registrationRows, paymentRows, resultRows] = await Promise.all([
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM student_course_registrations WHERE student_user_id = :studentUserId', { replacements: { studentUserId }, type: QueryTypes.SELECT, transaction }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM fee_payments fp JOIN fee_challans fc ON fc.id = fp.challan_id JOIN admission_applications aa ON aa.id = fc.application_id WHERE aa.student_user_id = :studentUserId', { replacements: { studentUserId }, type: QueryTypes.SELECT, transaction }),
    sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM student_marks WHERE student_user_id = :studentUserId', { replacements: { studentUserId }, type: QueryTypes.SELECT, transaction }),
  ]);
  return { registrations: Number(registrationRows[0]?.count ?? 0), payments: Number(paymentRows[0]?.count ?? 0), results: Number(resultRows[0]?.count ?? 0) };
}
