import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';
import { actor, bool, createTable, currency, date, dateTime, dropTables, enumOf, fk, idColumn, json, money, percent, str, text, timestamps, uint } from '../migrationHelpers.js';

/**
 * Admission-stage finance: fee heads, fee structures per programme and fee group (domestic / overseas /
 * international, any currency), installment plans, exchange rates, per-application fee assessments
 * (versioned, with adjustment lines), challans, payments (online and counter), credits and sponsors.
 */
export const FEE_CATEGORIES = ['ADMISSION', 'REGISTRATION', 'TUITION', 'SECURITY', 'LIBRARY', 'LAB', 'EXAM', 'TRANSPORT', 'HOSTEL', 'UTILITIES', 'INSURANCE', 'TAX', 'OTHER'] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'fee_heads', {
    id: idColumn, code: { ...str(40, false), unique: true }, name: str(150, false), category: enumOf(FEE_CATEGORIES),
    refund_class: enumOf(['NON_REFUNDABLE', 'REFUNDABLE_ON_CLEARANCE', 'SCHEDULE', 'PRO_RATA', 'FULL_BEFORE_CLASSES'], false, 'SCHEDULE'),
    is_scholarship_eligible: bool(false), display_order: uint(false, 100), is_active: bool(true), ...timestamps,
  });
  await createTable(queryInterface, 'exchange_rates', {
    id: idColumn, currency: { type: DataTypes.CHAR(3), allowNull: false }, rate_to_pkr: { type: DataTypes.DECIMAL(14, 4), allowNull: false }, effective_from: date(false), source: str(120), created_by: actor(), ...timestamps,
  }, [{ fields: ['currency', 'effective_from'], name: 'uq_exchange_rate_currency_date', unique: true }]);
  await createTable(queryInterface, 'fee_structures', {
    id: idColumn, code: { ...str(60, false), unique: true }, name: str(180, false), program_id: fk('programs'), admission_session_id: fk('admission_sessions', true, 'SET NULL'), academic_year_id: fk('academic_years', true, 'SET NULL'),
    fee_group: enumOf(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'], false, 'DOMESTIC'), currency: currency(), effective_from: date(false), effective_until: date(), status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
    first_semester_credit_hours: uint(true), enrollment_payment_rule: enumOf(['NONE', 'FIRST_CHALLAN', 'PERCENT_OF_NET'], false, 'FIRST_CHALLAN'), enrollment_payment_percent: percent(true),
    late_fee_per_day: money(false, 0), late_fee_cap: money(true), grace_days: uint(false, 0), notes: text(), created_by: actor(), updated_by: actor(), ...timestamps,
  }, [{ fields: ['program_id', 'fee_group', 'status', 'effective_from'], name: 'idx_fee_structure_lookup' }]);
  await createTable(queryInterface, 'fee_structure_items', {
    id: idColumn, fee_structure_id: fk('fee_structures', false, 'CASCADE'), fee_head_id: fk('fee_heads'), basis: enumOf(['FIXED', 'PER_CREDIT_HOUR', 'PERCENT_OF_TUITION'], false, 'FIXED'), amount: money(false),
    applies_to: enumOf(['ADMISSION_STAGE', 'FIRST_SEMESTER', 'EVERY_SEMESTER', 'SUMMER_SEMESTER', 'ONE_TIME'], false, 'FIRST_SEMESTER'), is_optional: bool(false), display_order: uint(false, 100), ...timestamps,
  }, [{ fields: ['fee_structure_id', 'fee_head_id', 'applies_to'], name: 'uq_fee_structure_item', unique: true }]);
  await createTable(queryInterface, 'installment_plans', {
    id: idColumn, code: { ...str(40, false), unique: true }, name: str(150, false), installments: uint(false), schedule: json(false), anchor: enumOf(['OFFER_ACCEPTANCE', 'CLASSES_START'], false, 'CLASSES_START'),
    applies_to_categories: json(), surcharge_percent: percent(false, 0), is_active: bool(true), ...timestamps,
  });
  await createTable(queryInterface, 'fee_sponsors', {
    id: idColumn, code: { ...str(40, false), unique: true }, name: str(180, false), sponsor_type: enumOf(['GOVERNMENT', 'HEC', 'NGO', 'CORPORATE', 'EMBASSY', 'INDIVIDUAL', 'UNIVERSITY_ENDOWMENT']), contact_name: str(150), email: str(190), phone: str(30), is_active: bool(true), ...timestamps,
  });
  await createTable(queryInterface, 'admission_fee_assessments', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), version: uint(false, 1), status: enumOf(['DRAFT', 'ISSUED', 'SUPERSEDED', 'CANCELLED'], false, 'DRAFT'), fee_structure_id: fk('fee_structures'),
    fee_group: enumOf(['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL']), currency: currency(), exchange_rate: { type: DataTypes.DECIMAL(14, 4), allowNull: true }, credit_hours_assumed: uint(true),
    gross_amount: money(false, 0), adjustment_total: money(false, 0), net_amount: money(false, 0), installment_plan_id: fk('installment_plans', true, 'SET NULL'), issued_by: actor(), issued_at: dateTime(), notes: text(), ...timestamps,
  }, [{ fields: ['application_id', 'version'], name: 'uq_assessment_application_version', unique: true }, { fields: ['application_id', 'status'], name: 'idx_assessment_application_status' }]);
  await createTable(queryInterface, 'admission_fee_assessment_lines', {
    id: idColumn, assessment_id: fk('admission_fee_assessments', false, 'CASCADE'), fee_head_id: fk('fee_heads'), description: str(255, false), basis: enumOf(['FIXED', 'PER_CREDIT_HOUR', 'PERCENT_OF_TUITION']),
    quantity: { type: DataTypes.DECIMAL(10, 2), allowNull: false, defaultValue: 1 }, unit_amount: money(false), gross_amount: money(false), adjustment_amount: money(false, 0), net_amount: money(false),
    refund_class: str(30, false), scholarship_eligible: bool(false), is_optional: bool(false), ...timestamps,
  }, [{ fields: ['assessment_id'], name: 'idx_assessment_line_assessment' }]);
  await createTable(queryInterface, 'fee_challans', {
    id: idColumn, challan_number: { ...str(50, false), unique: true }, application_id: fk('admission_applications', false, 'CASCADE'), assessment_id: fk('admission_fee_assessments'),
    challan_type: enumOf(['ENROLLMENT', 'INSTALLMENT', 'ADJUSTMENT', 'LATE_FEE', 'OTHER'], false, 'ENROLLMENT'), installment_number: uint(false, 1), currency: currency(), amount_due: money(false), amount_paid: money(false, 0), late_fee_accrued: money(false, 0),
    due_date: date(false), status: enumOf(['UNPAID', 'PENDING_VERIFICATION', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED', 'WAIVED', 'REFUNDED'], false, 'UNPAID'), issued_at: dateTime(false), cancelled_reason: str(500), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_challan_application_status' }, { fields: ['due_date', 'status'], name: 'idx_challan_due_status' }]);
  await createTable(queryInterface, 'fee_challan_lines', {
    id: idColumn, challan_id: fk('fee_challans', false, 'CASCADE'), assessment_line_id: fk('admission_fee_assessment_lines'), amount: money(false), ...timestamps,
  }, [{ fields: ['challan_id', 'assessment_line_id'], name: 'uq_challan_line', unique: true }]);
  await createTable(queryInterface, 'applicant_fee_credits', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), student_user_id: fk('users', true, 'SET NULL'), currency: currency(), amount: money(false), remaining_amount: money(false),
    reason: enumOf(['DEFERRAL', 'OVERPAYMENT', 'REFUND_TO_CREDIT', 'TRANSFER', 'ADJUSTMENT']), source_payment_id: uint(true), status: enumOf(['AVAILABLE', 'APPLIED', 'EXPIRED', 'CANCELLED'], false, 'AVAILABLE'), expires_at: dateTime(), notes: str(500), created_by: actor(), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_credit_application_status' }]);
  await createTable(queryInterface, 'fee_payments', {
    id: idColumn, receipt_number: { ...str(50, false), unique: true }, challan_id: fk('fee_challans'), application_id: fk('admission_applications', false, 'CASCADE'), amount: money(false), currency: currency(),
    exchange_rate: { type: DataTypes.DECIMAL(14, 4), allowNull: true }, amount_pkr: money(true),
    method: enumOf(['BANK_DEPOSIT', 'BANK_TRANSFER', 'WIRE_TRANSFER', 'ONLINE_GATEWAY', 'CASH_COUNTER', 'CHEQUE', 'PAY_ORDER', 'DEMAND_DRAFT', 'SPONSOR_PAYMENT', 'CREDIT_ADJUSTMENT']),
    channel: enumOf(['ONLINE', 'OFFLINE'], false, 'OFFLINE'), reference: str(120), bank_name: str(120), instrument_number: str(60), instrument_date: date(), deposit_date: date(), received_by: actor(), sponsor_id: fk('fee_sponsors', true, 'SET NULL'), credit_id: fk('applicant_fee_credits', true, 'SET NULL'),
    status: enumOf(['PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'BOUNCED', 'REVERSED'], false, 'PENDING_VERIFICATION'), verified_by: actor(), verified_at: dateTime(), rejection_reason: str(500), ...timestamps,
  }, [{ fields: ['challan_id', 'status'], name: 'idx_fee_payment_challan_status' }, { fields: ['method', 'reference'], name: 'uq_fee_payment_method_reference', unique: true }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['fee_payments', 'applicant_fee_credits', 'fee_challan_lines', 'fee_challans', 'admission_fee_assessment_lines', 'admission_fee_assessments', 'fee_sponsors', 'installment_plans', 'fee_structure_items', 'fee_structures', 'exchange_rates', 'fee_heads']);
}
