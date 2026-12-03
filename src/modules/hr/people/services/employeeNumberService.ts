import { Op, QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { EmployeeNumberFormat, EmployeeNumberRegistry } from '../models/foundation.js';
import type { Row } from '../models/define.js';
import { todayIso } from './dates.js';
import { HrError } from '../../../../services/hr/hrErrors.js';
import { numberScopeKey, renderEmployeeNumber, type NumberContext, type NumberScope } from './employeeNumberTemplate.js';

/**
 * Employee numbers come from a published, effective-dated format and a per-scope sequence row locked inside the caller's
 * transaction (concurrent hires cannot receive the same number). The registry also remembers voided numbers.
 */
export async function resolveFormat(category: string, transaction?: Transaction, today: string = todayIso()): Promise<Row | null> {
  const formats = await EmployeeNumberFormat.findAll({ where: { status: 'PUBLISHED', effectiveFrom: { [Op.lte]: today }, [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }] }, order: [['effectiveFrom', 'DESC']], transaction });
  return formats.find((f) => Array.isArray(f.appliesToCategories) && f.appliesToCategories.length && f.appliesToCategories.includes(category)) ?? formats.find((f) => !f.appliesToCategories?.length) ?? null;
}

export async function generateEmployeeNumber(input: { category: string; departmentCode?: string | null; date?: string; issuedBy: number | null }, transaction: Transaction): Promise<{ employeeNumber: string; formatId: number; scopeKey: string; sequence: number }> {
  const date = input.date ?? todayIso(); const format = await resolveFormat(input.category, transaction, date);
  if (!format) throw new HrError('No published employee number format is in effect', 409);
  const context: NumberContext = { year: Number(date.slice(0, 4)), category: input.category, departmentCode: input.departmentCode ?? null };
  const scopeKey = numberScopeKey(format.sequenceScope as NumberScope, context);
  await sequelize.query('INSERT IGNORE INTO hr_employee_number_sequences (format_id, scope_key, last_value, created_at, updated_at) VALUES (:formatId, :scopeKey, :start, NOW(), NOW())', { replacements: { formatId: format.id, scopeKey, start: Number(format.sequenceStart) - 1 }, type: QueryTypes.INSERT, transaction });
  const [row] = await sequelize.query<{ id: number; last_value: number }>('SELECT id, last_value FROM hr_employee_number_sequences WHERE format_id = :formatId AND scope_key = :scopeKey FOR UPDATE', { replacements: { formatId: format.id, scopeKey }, type: QueryTypes.SELECT, transaction });
  let value = Number(row.last_value);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    value += 1; const employeeNumber = renderEmployeeNumber(format.template, context, value);
    if (await EmployeeNumberRegistry.count({ where: { employeeNumber }, transaction })) continue;
    await sequelize.query('UPDATE hr_employee_number_sequences SET last_value = :value, updated_at = NOW() WHERE id = :id', { replacements: { value, id: row.id }, type: QueryTypes.UPDATE, transaction });
    await EmployeeNumberRegistry.create({ employeeNumber, formatId: format.id, scopeKey, sequenceValue: value, status: 'ASSIGNED', issuedBy: input.issuedBy, issuedAt: new Date() }, { transaction });
    return { employeeNumber, formatId: format.id, scopeKey, sequence: value };
  }
  throw new HrError('Could not allocate a unique employee number', 500);
}
