import type { QueryInterface } from 'sequelize';
import { actor, createTable, date, dateTime, dropTables, enumOf, fk, idColumn, bool, money, str, uint } from '../migrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'fee_fine_policies', {
    id: idColumn, code: { ...str(60, false), unique: true }, name: str(180, false), fine_type: enumOf(['FIXED', 'PERCENT']), frequency: enumOf(['DAILY', 'WEEKLY', 'MONTHLY']),
    grace_days: uint(false, 0), rate: money(false), maximum_fine: money(true), compounding: bool(false), admission_session_id: fk('admission_sessions', true, 'SET NULL'), program_id: fk('programs', true, 'SET NULL'),
    effective_from: date(false), effective_until: date(), is_active: bool(false), created_by: actor(), updated_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['admission_session_id', 'program_id', 'is_active'], name: 'idx_fee_fine_policy_scope' }]);
  await createTable(queryInterface, 'fee_fine_ledger', {
    id: idColumn, challan_id: fk('fee_challans', false, 'CASCADE'), application_id: fk('admission_applications', false, 'CASCADE'), policy_id: fk('fee_fine_policies', false, 'RESTRICT'),
    period_start: date(false), period_end: date(false), overdue_units: uint(false), base_amount: money(false), rate: money(false), fine_amount: money(false), source: enumOf(['SCHEDULED', 'ON_DEMAND', 'REVERSAL']), created_by: actor(), created_at: dateTime(false), updated_at: dateTime(false),
  }, [{ fields: ['challan_id', 'period_start', 'period_end'], name: 'uq_fee_fine_period', unique: true }, { fields: ['application_id', 'created_at'], name: 'idx_fee_fine_application' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['fee_fine_ledger', 'fee_fine_policies']);
}
