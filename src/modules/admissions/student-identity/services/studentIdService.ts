import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { StudentsUser } from '../../../../models/index.js';
import { StudentIdFormat, StudentIdRegistry, type Row } from '../../student-records/models/admissionManagement.js';
import type { AdmissionContext } from '../../applications/services/admissionContext.js';
import { todayIso } from '../../applications/services/admissionContext.js';
import { renderStudentNumber, sequenceScopeKey, type SequenceScope, type StudentIdContext } from './studentIdTemplate.js';

export type NumberKind = 'REGISTRATION_NUMBER' | 'ROLL_NUMBER' | 'ID_CARD_NUMBER';
const identifierForKind = (kind: NumberKind): 'STUDENT_ID' | 'ROLL_NUMBER' | 'ID_CARD' => kind === 'REGISTRATION_NUMBER' ? 'STUDENT_ID' : kind === 'ROLL_NUMBER' ? 'ROLL_NUMBER' : 'ID_CARD';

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

export async function resolveFormat(awardLevel: string | null, transaction?: Transaction, today: string = todayIso(), identifierType: 'STUDENT_ID' | 'ROLL_NUMBER' | 'ID_CARD' = 'STUDENT_ID'): Promise<Row | null> {
  const formats = await StudentIdFormat.findAll({ where: { identifierType, status: 'PUBLISHED', effectiveFrom: { [Op.lte]: today }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }] }, order: [['effectiveFrom', 'DESC']], transaction });
  const specific = formats.find((format) => Array.isArray(format.appliesToAwardLevels) && format.appliesToAwardLevels.length && awardLevel && format.appliesToAwardLevels.includes(awardLevel));
  return specific ?? formats.find((format) => !format.appliesToAwardLevels?.length) ?? null;
}

export type NumberGenerationContext = AdmissionContext | { idContext: StudentIdContext; ownerKey: string; studentUserId?: number };
export async function generateNumber(kind: NumberKind, context: NumberGenerationContext, issuedBy: number | null, transaction: Transaction): Promise<{ studentNumber: string; formatId: number; scopeKey: string; sequence: number; reused: boolean }> {
  const identifierType = identifierForKind(kind);
  if (kind === 'ID_CARD_NUMBER' && 'ownerKey' in context) {
    const [existing] = await sequelize.query<{ numberValue: string; formatId: number; scopeKey: string; sequenceValue: number }>('SELECT number_value AS numberValue, format_id AS formatId, scope_key AS scopeKey, sequence_value AS sequenceValue FROM sis_id_card_number_registry WHERE owner_key=:ownerKey AND status=\'ASSIGNED\' LIMIT 1', { replacements: { ownerKey: context.ownerKey }, type: QueryTypes.SELECT, transaction });
    if (existing) return { studentNumber: existing.numberValue, formatId: Number(existing.formatId), scopeKey: existing.scopeKey, sequence: Number(existing.sequenceValue), reused: true };
  }
  if (kind !== 'ID_CARD_NUMBER' && 'application' in context) {
    const existing = await StudentIdRegistry.findOne({ where: { applicationId: context.application.id, identifierType, status: 'ASSIGNED' }, transaction });
    if (existing) return { studentNumber: existing.studentNumber, formatId: existing.formatId, scopeKey: existing.scopeKey, sequence: existing.sequenceValue, reused: true };
  }
  const selectedFormat = await resolveFormat('idContext' in context ? null : context.awardLevel, transaction, todayIso(), identifierType);
  if (!selectedFormat) throw new Error(`No published ${identifierType === 'STUDENT_ID' ? 'student ID' : 'roll number'} format is in effect`);
  const format = await StudentIdFormat.findByPk(selectedFormat.id, { transaction, lock: transaction.LOCK.UPDATE });
  const today = todayIso();
  if (!format || format.status !== 'PUBLISHED' || String(format.effectiveFrom) > today || (format.effectiveUntil && String(format.effectiveUntil) < today)) {
    throw new Error(`No published ${identifierType === 'STUDENT_ID' ? 'student ID' : 'roll number'} format is in effect`);
  }
  const idContext = 'idContext' in context ? context.idContext : studentIdContext(context);
  const scopeKey = sequenceScopeKey(format.sequenceScope as SequenceScope, idContext);
  await sequelize.query('INSERT IGNORE INTO student_id_sequences (format_id, scope_key, last_value, created_at, updated_at) VALUES (:formatId, :scopeKey, :start, NOW(), NOW())', { replacements: { formatId: format.id, scopeKey, start: Number(format.sequenceStart) - 1 }, type: QueryTypes.INSERT, transaction });
  const [sequenceRow] = await sequelize.query<{ id: number; last_value: number }>('SELECT id, last_value FROM student_id_sequences WHERE format_id = :formatId AND scope_key = :scopeKey FOR UPDATE', { replacements: { formatId: format.id, scopeKey }, type: QueryTypes.SELECT, transaction });
  let value = Number(sequenceRow.last_value);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    value += 1;
    const studentNumber = renderStudentNumber(format.template, idContext, value);
    const reserved = await sequelize.query<{ numberValue: string }>('SELECT number_value AS numberValue FROM sis_reserved_numbers WHERE number_value=:studentNumber AND status=\'RESERVED\' LIMIT 1', { replacements: { studentNumber }, type: QueryTypes.SELECT, transaction });
    const cardTaken = kind === 'ID_CARD_NUMBER' ? Number((await sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM sis_id_card_number_registry WHERE number_value=:studentNumber AND status=\'ASSIGNED\'', { replacements: { studentNumber }, type: QueryTypes.SELECT, transaction }))[0]?.count ?? 0) : 0;
    const taken = (await StudentIdRegistry.count({ where: { studentNumber }, transaction })) + (await StudentsUser.count({ where: identifierType === 'STUDENT_ID' ? { studentNumber } : { rollNumber: studentNumber }, transaction })) + cardTaken + reserved.length;
    if (taken) continue;
    await sequelize.query('UPDATE student_id_sequences SET last_value = :value, updated_at = NOW() WHERE id = :id', { replacements: { value, id: sequenceRow.id }, type: QueryTypes.UPDATE, transaction });
    if (kind === 'ID_CARD_NUMBER' && 'ownerKey' in context) await sequelize.query('INSERT INTO sis_id_card_number_registry (number_value,format_id,scope_key,sequence_value,student_user_id,owner_key,status,issued_by,issued_at,created_at,updated_at) VALUES (:numberValue,:formatId,:scopeKey,:sequenceValue,:studentUserId,:ownerKey,\'ASSIGNED\',:issuedBy,NOW(),NOW(),NOW())', { replacements: { numberValue: studentNumber, formatId: format.id, scopeKey, sequenceValue: value, studentUserId: context.studentUserId, ownerKey: context.ownerKey, issuedBy }, type: QueryTypes.INSERT, transaction });
    else { const admissionContext = context as AdmissionContext; await StudentIdRegistry.create({ studentNumber, identifierType, formatId: format.id, scopeKey, sequenceValue: value, applicationId: admissionContext.application.id, programId: admissionContext.program.id, status: 'ASSIGNED', issuedBy, issuedAt: new Date() }, { transaction }); }
    await format.increment('issuedCount', { by: 1, transaction });
    return { studentNumber, formatId: format.id, scopeKey, sequence: value, reused: false };
  }
  throw new Error('Could not allocate a unique student number');
}

export async function generateStudentNumber(context: AdmissionContext, issuedBy: number | null, transaction: Transaction, identifierType: 'STUDENT_ID' | 'ROLL_NUMBER' = 'STUDENT_ID') {
  return generateNumber(identifierType === 'STUDENT_ID' ? 'REGISTRATION_NUMBER' : 'ROLL_NUMBER', context, issuedBy, transaction);
}
