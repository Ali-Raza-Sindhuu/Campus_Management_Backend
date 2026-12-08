import { QueryTypes, type QueryInterface } from 'sequelize';
import { actor, addColumns, createTable, date, dateTime, enumOf, fk, idColumn, json, str, text, timestamps, uint } from '../hrMigrationHelpers.js';

const permissions = ['hr.contract.view', 'hr.contract.create', 'hr.contract.update', 'hr.contract.delete', 'hr.contract.renew', 'hr.contract.terminate', 'hr.contract.approve', 'hr.contract.apply', 'hr.promotion.view', 'hr.promotion.create', 'hr.promotion.update', 'hr.promotion.delete', 'hr.promotion.approve', 'hr.promotion.apply', 'hr.transfer.view', 'hr.transfer.create', 'hr.transfer.update', 'hr.transfer.delete', 'hr.transfer.approve', 'hr.transfer.apply'];

export async function up(queryInterface: QueryInterface): Promise<void> {
  await queryInterface.changeColumn('hr_contracts', 'status', enumOf(['DRAFT', 'ACTIVE', 'EXPIRED', 'TERMINATED', 'RENEWED'], false, 'DRAFT'));
  await addColumns(queryInterface, 'hr_contracts', {
    contract_type: enumOf(['PERMANENT', 'FIXED_TERM', 'VISITING', 'PROBATION'], false, 'FIXED_TERM'),
    idempotency_key: str(190, true),
    version_number: uint(false, 1),
    previous_version_id: fk('hr_contracts', true, 'SET NULL'),
  });
  await queryInterface.addIndex('hr_contracts', ['idempotency_key'], { name: 'uq_hr_contract_idempotency', unique: true }).catch(() => undefined);
  await addColumns(queryInterface, 'hr_probations', { recommended_by: actor(), recommendation: text(), approved_by: actor(), effective_date: date() });
  await addColumns(queryInterface, 'hr_promotions', { from_designation_id: uint(), to_designation_id: uint(), from_pay_scale: str(80), to_pay_scale: str(80), reason: text(), approval_chain: json(), request_id: str(190), applied_at: dateTime() });
  await addColumns(queryInterface, 'hr_transfers', { to_org_unit_id: uint(), handover_plan: text(), approval_chain: json(), request_id: str(190), applied_at: dateTime() });
  await queryInterface.addIndex('hr_promotions', ['request_id'], { name: 'uq_hr_promotion_request', unique: true }).catch(() => undefined);
  await queryInterface.addIndex('hr_transfers', ['request_id'], { name: 'uq_hr_transfer_request', unique: true }).catch(() => undefined);
  await createTable(queryInterface, 'hr_contract_expiry_alerts', { id: idColumn, contract_id: fk('hr_contracts', false, 'CASCADE'), alert_date: date(false), status: enumOf(['OPEN', 'ACKNOWLEDGED'], false, 'OPEN'), acknowledged_by: actor(), acknowledged_at: dateTime(), ...timestamps }, [{ fields: ['contract_id', 'alert_date'], name: 'uq_hr_contract_expiry_alert' }]);
  await createTable(queryInterface, 'hr_employment_history', { id: idColumn, employee_id: fk('hr_employees', false, 'RESTRICT'), event_type: str(60, false), from_value: json(), to_value: json(), effective_date: date(false), actor_user_id: actor(), request_id: str(190), ...timestamps }, [{ fields: ['employee_id', 'effective_date'], name: 'idx_hr_employment_history_employee_date' }]);
  await queryInterface.sequelize.query('INSERT IGNORE INTO system_permissions (code,name,description,created_at,updated_at) VALUES ' + permissions.map((code) => `(:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')},:${code.replaceAll('.', '_')}_description,NOW(),NOW())`).join(','), { replacements: Object.fromEntries(permissions.flatMap((code) => { const key = code.replaceAll('.', '_'); return [[key, code], [`${key}_description`, `HR lifecycle permission ${code}`]]; })), type: QueryTypes.INSERT });
  await queryInterface.sequelize.query("INSERT IGNORE INTO role_permissions (role_id,permission_id,created_at,updated_at) SELECT r.id,p.id,NOW(),NOW() FROM roles r CROSS JOIN system_permissions p WHERE r.name IN ('ADMIN','SUPER_ADMIN') AND p.code IN (:permissions)", { replacements: { permissions }, type: QueryTypes.INSERT });
}

export async function down(queryInterface: QueryInterface): Promise<void> { void queryInterface; /* applied migrations are never edited or reversed */ }
