import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';
import { actor, bool, createTable, currency, date, dateTime, dropTables, enumOf, fk, idColumn, json, money, percent, str, text, timestamps, uint } from '../migrationHelpers.js';

/**
 * Withdrawal, refund and deferral handling, credit-transfer evaluation for lateral/transfer entry,
 * and issued admission letters (offer, conditional offer, confirmation for visa, scholarship award ...).
 */
export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'refund_policies', {
    id: idColumn, code: { ...str(50, false), unique: true }, name: str(180, false), applies_to_award_levels: json(), effective_from: date(false), effective_until: date(), status: enumOf(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
    tuition_schedule: json(false), non_refundable_categories: json(), failed_condition_tuition_percent: percent(false, 100), university_error_refund_all: bool(true), visa_refusal_tuition_percent: percent(false, 100),
    deferral_retained_categories: json(), claim_window_days: uint(false, 365), notes: text(), created_by: actor(), ...timestamps,
  }, [{ fields: ['status', 'effective_from'], name: 'idx_refund_policy_status_effective' }]);
  await createTable(queryInterface, 'admission_withdrawals', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), enrollment_id: fk('admission_enrollments', true, 'SET NULL'),
    reason_type: enumOf(['VOLUNTARY', 'FAILED_CONDITIONS', 'VISA_REFUSED', 'UNIVERSITY_ERROR', 'DISCIPLINARY', 'NON_PAYMENT', 'DEATH_OR_ILLNESS', 'DUPLICATE', 'OTHER']), reason: text(), requested_by: actor(), requested_at: dateTime(false), effective_date: date(false),
    status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED', 'COMPLETED'], false, 'REQUESTED'), decided_by: actor(), decided_at: dateTime(), decision_notes: text(), refund_request_id: uint(true), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_withdrawal_application_status' }]);
  await createTable(queryInterface, 'refund_requests', {
    id: idColumn, refund_number: { ...str(50, false), unique: true }, application_id: fk('admission_applications', false, 'CASCADE'), withdrawal_id: fk('admission_withdrawals', true, 'SET NULL'), deferral_id: uint(true), policy_id: fk('refund_policies'), currency: currency(),
    gross_paid: money(false), refundable_amount: money(false), retained_amount: money(false), status: enumOf(['CALCULATED', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PAID', 'CANCELLED'], false, 'CALCULATED'),
    payout_method: enumOf(['BANK_TRANSFER', 'CHEQUE', 'CASH', 'CREDIT_TO_DEFERRAL'], true), payout_account_title: str(180), payout_account_number: str(80), payout_reference: str(120),
    requested_by: actor(), approved_by: actor(), approved_at: dateTime(), paid_by: actor(), paid_at: dateTime(), rejection_reason: str(500), calculation: json(), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_refund_application_status' }]);
  await createTable(queryInterface, 'refund_request_lines', {
    id: idColumn, refund_id: fk('refund_requests', false, 'CASCADE'), fee_head_id: fk('fee_heads', true, 'SET NULL'), description: str(255, false), paid_amount: money(false), refundable_percent: percent(false, 0), refund_amount: money(false, 0), retained_amount: money(false, 0), basis: str(200), ...timestamps,
  });
  await createTable(queryInterface, 'admission_deferrals', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), from_session_id: fk('admission_sessions'), to_session_id: fk('admission_sessions'), reason: text(false),
    status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED'], false, 'REQUESTED'), retained_credit_id: fk('applicant_fee_credits', true, 'SET NULL'), requested_by: actor(), decided_by: actor(), decided_at: dateTime(), decision_notes: text(), new_application_id: fk('admission_applications', true, 'SET NULL'), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_deferral_application_status' }]);
  await createTable(queryInterface, 'admission_credit_transfer_requests', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), pathway_id: fk('programme_pathways', true, 'SET NULL'), previous_institution: str(180, false), previous_program: str(180), previous_cgpa: { type: DataTypes.DECIMAL(3, 2), allowNull: true },
    status: enumOf(['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'], false, 'SUBMITTED'), credits_claimed: uint(false, 0), credits_approved: uint(false, 0), decided_by: actor(), decided_at: dateTime(), notes: text(), created_by: actor(), ...timestamps,
  }, [{ fields: ['application_id'], name: 'uq_credit_transfer_application', unique: true }]);
  await createTable(queryInterface, 'admission_credit_transfer_lines', {
    id: idColumn, request_id: fk('admission_credit_transfer_requests', false, 'CASCADE'), external_course_code: str(40), external_course_name: str(180, false), external_credits: uint(false), external_grade: str(10), mapped_course_id: fk('courses', true, 'SET NULL'),
    approved_credits: uint(false, 0), status: enumOf(['PENDING', 'APPROVED', 'REJECTED'], false, 'PENDING'), remarks: str(500), ...timestamps,
  });
  await createTable(queryInterface, 'admission_letters', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), letter_type: enumOf(['OFFER', 'CONDITIONAL_OFFER', 'ADMISSION_CONFIRMATION', 'VISA_SUPPORT', 'SCHOLARSHIP_AWARD', 'FEE_ASSESSMENT', 'WAITLIST', 'REJECTION', 'WITHDRAWAL_ACKNOWLEDGEMENT']),
    letter_number: { ...str(50, false), unique: true }, subject: str(255, false), body_html: { type: DataTypes.TEXT('long'), allowNull: false }, data: json(), status: enumOf(['ISSUED', 'REVOKED'], false, 'ISSUED'), issued_by: actor(), issued_at: dateTime(false), ...timestamps,
  }, [{ fields: ['application_id', 'letter_type'], name: 'idx_letter_application_type' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['admission_letters', 'admission_credit_transfer_lines', 'admission_credit_transfer_requests', 'admission_deferrals', 'refund_request_lines', 'refund_requests', 'admission_withdrawals', 'refund_policies']);
}
