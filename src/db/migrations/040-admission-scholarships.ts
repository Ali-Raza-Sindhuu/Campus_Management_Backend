import type { QueryInterface } from 'sequelize';
import { actor, bool, createTable, currency, date, dateTime, dropTables, enumOf, fk, idColumn, json, money, percent, str, text, timestamps, uint } from '../migrationHelpers.js';
import { DataTypes } from 'sequelize';

/**
 * Scholarships and fee adjustments (maker-checker). Schemes model the categories private universities
 * use: merit bands, need-based, orphan, hafiz-e-Quran, kinship, employee / armed-forces ward, sports,
 * disability, gender-targeted and externally funded (HEC, PEEF, Ehsaas ...). Awards carry duration,
 * continuation criteria and funding source; adjustments apply approved awards or one-off waivers to an assessment.
 */
export const SCHOLARSHIP_CATEGORIES = ['MERIT', 'NEED_BASED', 'ORPHAN', 'HAFIZ_QURAN', 'KINSHIP', 'EMPLOYEE_WARD', 'ARMED_FORCES_WARD', 'SPORTS', 'DISABLED', 'GENDER_TARGETED', 'EXTERNAL', 'INTERNATIONAL', 'OTHER'] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'scholarship_schemes', {
    id: idColumn, code: { ...str(50, false), unique: true }, name: str(180, false), description: text(), category: enumOf(SCHOLARSHIP_CATEGORIES),
    funding_source: enumOf(['UNIVERSITY', 'HEC', 'GOVERNMENT', 'DONOR', 'SPONSOR'], false, 'UNIVERSITY'), sponsor_id: fk('fee_sponsors', true, 'SET NULL'),
    benefit_type: enumOf(['PERCENT', 'FIXED_AMOUNT', 'FULL'], false, 'PERCENT'), benefit_value: money(true), max_benefit_value: money(true), currency: currency(),
    applies_to_categories: json(), applicant_types: json(), degree_award_levels: json(), program_ids: json(), eligibility: json(),
    requires_application: bool(true), auto_award: bool(false), duration_type: enumOf(['ONE_TIME', 'FIRST_SEMESTER', 'STANDARD_DURATION', 'ACADEMIC_YEAR_RENEWABLE'], false, 'STANDARD_DURATION'), duration_semesters: uint(true), continuation: json(),
    is_stackable: bool(false), exclusivity_group: str(40), max_combined_percent: percent(false, 100), seats_per_scope: uint(true), seat_scope: enumOf(['NONE', 'PER_PROGRAMME', 'PER_SESSION', 'PER_PROGRAMME_SESSION'], false, 'NONE'),
    application_start: date(), application_end: date(), approval_tiers: json(), status: enumOf(['DRAFT', 'ACTIVE', 'SUSPENDED', 'CLOSED'], false, 'DRAFT'), effective_from: date(), effective_until: date(), created_by: actor(), updated_by: actor(), ...timestamps,
  }, [{ fields: ['status', 'category'], name: 'idx_scholarship_scheme_status_category' }]);
  await createTable(queryInterface, 'scholarship_merit_bands', {
    id: idColumn, scheme_id: fk('scholarship_schemes', false, 'CASCADE'), qualification_level: str(40), min_percentage: percent(false), max_percentage: percent(false, 100), award_percent: percent(false), ...timestamps,
  }, [{ fields: ['scheme_id', 'min_percentage'], name: 'uq_merit_band_scheme_min', unique: true }]);
  await createTable(queryInterface, 'scholarship_applications', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), scheme_id: fk('scholarship_schemes'),
    status: enumOf(['APPLIED', 'UNDER_REVIEW', 'DOCUMENTS_REQUIRED', 'RECOMMENDED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'CANCELLED', 'WAITLISTED'], false, 'APPLIED'),
    requested_percent: percent(true), recommended_percent: percent(true), recommended_amount: money(true), approved_percent: percent(true), approved_amount: money(true), need_assessment: json(), rationale: text(), requires_escalation: bool(false),
    recommended_by: actor(), recommended_at: dateTime(), approved_by: actor(), approved_at: dateTime(), decision_notes: text(), created_by: actor(), ...timestamps,
  }, [{ fields: ['application_id', 'scheme_id'], name: 'uq_scholarship_application_scheme', unique: true }, { fields: ['scheme_id', 'status'], name: 'idx_scholarship_application_scheme_status' }]);
  await createTable(queryInterface, 'scholarship_awards', {
    id: idColumn, scholarship_application_id: fk('scholarship_applications', true, 'SET NULL'), application_id: fk('admission_applications', false, 'CASCADE'), scheme_id: fk('scholarship_schemes'), student_user_id: fk('users', true, 'SET NULL'),
    benefit_type: enumOf(['PERCENT', 'FIXED_AMOUNT', 'FULL']), benefit_percent: percent(true), benefit_amount: money(true), currency: currency(), applies_to_categories: json(), valid_from_semester_number: uint(false, 1), duration_semesters: uint(true),
    status: enumOf(['PENDING_ACCEPTANCE', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'EXPIRED', 'COMPLETED', 'DECLINED'], false, 'PENDING_ACCEPTANCE'), accepted_at: dateTime(), award_letter_number: { ...str(50, true), unique: true }, continuation: json(),
    funding_source: str(20), sponsor_id: fk('fee_sponsors', true, 'SET NULL'), revoked_reason: str(500), revoked_by: actor(), created_by: actor(), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_award_application_status' }, { fields: ['scheme_id', 'status'], name: 'idx_award_scheme_status' }]);
  await createTable(queryInterface, 'fee_adjustments', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), assessment_id: fk('admission_fee_assessments', true, 'SET NULL'),
    adjustment_type: enumOf(['SCHOLARSHIP', 'DISCOUNT', 'WAIVER', 'SURCHARGE', 'LATE_FEE_WAIVER', 'PROCESSING_FEE_WAIVER', 'CORRECTION', 'CREDIT_TRANSFER_REBATE']),
    scholarship_award_id: fk('scholarship_awards', true, 'SET NULL'), fee_head_id: fk('fee_heads', true, 'SET NULL'), calc: enumOf(['PERCENT', 'FIXED'], false, 'PERCENT'), value: { type: DataTypes.DECIMAL(12, 2), allowNull: false }, computed_amount: money(true),
    reason: text(false), status: enumOf(['REQUESTED', 'APPROVED', 'REJECTED', 'APPLIED', 'REVERSED', 'CANCELLED'], false, 'REQUESTED'), requested_by: actor(), approved_by: actor(), approved_at: dateTime(), decision_notes: text(), applied_at: dateTime(),
    funded_by_sponsor_id: fk('fee_sponsors', true, 'SET NULL'), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_adjustment_application_status' }]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['fee_adjustments', 'scholarship_awards', 'scholarship_applications', 'scholarship_merit_bands', 'scholarship_schemes']);
}
