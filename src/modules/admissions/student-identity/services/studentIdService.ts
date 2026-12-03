import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { StudentsUser } from '../../../../models/index.js';
import { StudentIdFormat, StudentIdRegistry, type Row } from '../../student-records/models/admissionManagement.js';
import type { AdmissionContext } from '../../applications/services/admissionContext.js';
import { todayIso } from '../../applications/services/admissionContext.js';
import { renderStudentNumber, sequenceScopeKey, type SequenceScope, type StudentIdContext } from './studentIdTemplate.js';

/**
 * Student number generation. Numbers come from a published, effective-dated format, a per-scope sequence row that is
 * locked inside the caller's transaction (no two concurrent approvals can receive the same number) and a registry that
 * also remembers voided numbers, so a number is never issued twice.
 */
export function studentIdContext(context: AdmissionContext): StudentIdContext {
  const season = context.intakeSemester?.season ?? (context.session.sessionType === 'OTHER' ? 'OTHER' : context.session.sessionType);
  const year = context.intakeSemester ? new Date(`${context.intakeSemester.startDate}T00:00:00Z`).getUTCFullYear() : new Date(`${(context.session.get('applicationStartDate') as string | null | undefined) ?? todayIso()}T00:00:00Z`).getUTCFullYear();
  return { year, season: season as StudentIdContext['season'], sessionId: context.session.id, programId: context.program.id, programCode: context.program.code, departmentCode: context.department?.code ?? null, degreeAbbreviation: context.degree?.abbreviation ?? null, applicantType: context.application.applicantType };
}

export async function resolveFormat(awardLevel: string | null, transaction?: Transaction, today: string = todayIso(), identifierType: 'STUDENT_ID' | 'ROLL_NUMBER' = 'STUDENT_ID'): Promise<Row | null> {
  const formats = await StudentIdFormat.findAll({ where: { identifierType, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: today }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }] }, order: [['effectiveFrom', 'DESC']], transaction });
  const specific = formats.find((format) => Array.isArray(format.appliesToAwardLevels) && format.appliesToAwardLevels.length && awardLevel && format.appliesToAwardLevels.includes(awardLevel));
  return specific ?? formats.find((format) => !format.appliesToAwardLevels?.length) ?? null;
}

export async function generateStudentNumber(context: AdmissionContext, issuedBy: number | null, transaction: Transaction, identifierType: 'STUDENT_ID' | 'ROLL_NUMBER' = 'STUDENT_ID'): Promise<{ studentNumber: string; formatId: number; scopeKey: string; sequence: number; reused: boolean }> {
  const existing = await StudentIdRegistry.findOne({ where: { applicationId: context.application.id, identifierType, status: 'ASSIGNED' }, transaction });
  if (existing) return { studentNumber: existing.studentNumber, formatId: existing.formatId, scopeKey: existing.scopeKey, sequence: existing.sequenceValue, reused: true };
  const selectedFormat = await resolveFormat(context.awardLevel, transaction, todayIso(), identifierType);
  if (!selectedFormat) throw new Error(`No published ${identifierType === 'STUDENT_ID' ? 'student ID' : 'roll number'} format is in effect`);
  const format = await StudentIdFormat.findByPk(selectedFormat.id, { transaction, lock: transaction.LOCK.UPDATE });
  const today = todayIso();
  if (!format || format.status !== 'PUBLISHED' || String(format.effectiveFrom) > today || (format.effectiveUntil && String(format.effectiveUntil) < today)) {
    throw new Error(`No published ${identifierType === 'STUDENT_ID' ? 'student ID' : 'roll number'} format is in effect`);
  }
  const idContext = studentIdContext(context);
  const scopeKey = sequenceScopeKey(format.sequenceScope as SequenceScope, idContext);
  await sequelize.query('INSERT IGNORE INTO student_id_sequences (format_id, scope_key, last_value, created_at, updated_at) VALUES (:formatId, :scopeKey, :start, NOW(), NOW())', { replacements: { formatId: format.id, scopeKey, start: Number(format.sequenceStart) - 1 }, type: QueryTypes.INSERT, transaction });
  const [sequenceRow] = await sequelize.query<{ id: number; last_value: number }>('SELECT id, last_value FROM student_id_sequences WHERE format_id = :formatId AND scope_key = :scopeKey FOR UPDATE', { replacements: { formatId: format.id, scopeKey }, type: QueryTypes.SELECT, transaction });
  let value = Number(sequenceRow.last_value);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    value += 1;
    const studentNumber = renderStudentNumber(format.template, idContext, value);
    const taken = (await StudentIdRegistry.count({ where: { studentNumber }, transaction })) + (await StudentsUser.count({ where: identifierType === 'STUDENT_ID' ? { studentNumber } : { rollNumber: studentNumber }, transaction }));
    if (taken) continue;
    await sequelize.query('UPDATE student_id_sequences SET last_value = :value, updated_at = NOW() WHERE id = :id', { replacements: { value, id: sequenceRow.id }, type: QueryTypes.UPDATE, transaction });
    await StudentIdRegistry.create({ studentNumber, identifierType, formatId: format.id, scopeKey, sequenceValue: value, applicationId: context.application.id, programId: context.program.id, status: 'ASSIGNED', issuedBy, issuedAt: new Date() }, { transaction });
    return { studentNumber, formatId: format.id, scopeKey, sequence: value, reused: false };
  }
  throw new Error('Could not allocate a unique student number');
}
