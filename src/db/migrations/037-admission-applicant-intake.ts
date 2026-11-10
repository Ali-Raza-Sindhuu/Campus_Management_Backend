import { QueryTypes, type QueryInterface } from 'sequelize';
import { actor, addColumns, bool, createTable, createdOnly, currency, date, dateTime, dropColumns, dropTables, enumOf, fk, idColumn, json, money, percent, str, text, timestamps, uint } from '../migrationHelpers.js';
import { DataTypes } from 'sequelize';

/**
 * Admission intake foundation:
 *  - applicant classification (domestic / overseas Pakistani / international), admission category (quota),
 *    entry type (fresh / lateral / transfer) and intake channel (online, walk-in, post ...)
 *  - offline handling: paper form number, who received it, original-document verification modes
 *  - international applicant details (passport, visa, NOC, equivalence, English proficiency, funding)
 *  - admission conditions (pending results, equivalence within N days, visa ...) with stage gates and deadlines
 *  - walk-in inquiries, duplicate-applicant flags, and one settings row
 *  - per-offering policy columns (offer validity, waitlist, international processing fee, gate enforcement)
 */
const APPLICANT_TYPES = ['DOMESTIC', 'OVERSEAS_PAKISTANI', 'INTERNATIONAL'] as const;
export const CONDITION_TYPES = ['RESULT_PENDING', 'EQUIVALENCE_CERTIFICATE', 'ENGLISH_PROFICIENCY', 'VISA', 'HEC_NOC', 'EMBASSY_NOC', 'MEDICAL_CLEARANCE', 'GUARDIAN_UNDERTAKING', 'SIGNED_UNDERTAKING', 'DOCUMENT_ORIGINALS', 'OTHER'] as const;

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'admission_applications', {
    applicant_type: enumOf(APPLICANT_TYPES, false, 'DOMESTIC'),
    admission_category: str(40, false, 'OPEN_MERIT'),
    entry_type: enumOf(['FRESH', 'LATERAL', 'TRANSFER'], false, 'FRESH'),
    entry_semester_number: uint(false, 1),
    intake_channel: enumOf(['ONLINE', 'WALK_IN', 'POST_MAIL', 'EDUCATION_FAIR', 'PARTNER_AGENT', 'EMBASSY', 'OTHER'], false, 'ONLINE'),
    paper_form_number: str(40),
    received_at: dateTime(),
    received_by: actor(),
    preference_rank: { type: DataTypes.TINYINT.UNSIGNED, allowNull: true },
    inquiry_id: uint(),
  });
  await queryInterface.sequelize.query("UPDATE admission_applications SET intake_channel = 'WALK_IN' WHERE application_source = 'MANUAL' AND intake_channel = 'ONLINE'", { type: QueryTypes.BULKUPDATE });
  await queryInterface.addIndex('admission_applications', ['paper_form_number'], { name: 'uq_application_paper_form', unique: true }).catch(() => undefined);
  await queryInterface.addIndex('admission_applications', ['applicant_type', 'admission_category'], { name: 'idx_application_type_category' }).catch(() => undefined);

  await addColumns(queryInterface, 'application_documents', {
    verification_mode: enumOf(['ONLINE_UPLOAD', 'ORIGINAL_SIGHTED', 'ATTESTED_COPY'], false, 'ONLINE_UPLOAD'),
    expires_at: date(),
    hard_copy_received_at: dateTime(),
    hard_copy_location: str(80),
  });
  await addColumns(queryInterface, 'academic_records', { result_status: enumOf(['DECLARED', 'AWAITED'], false, 'DECLARED'), expected_result_date: date() });
  await addColumns(queryInterface, 'admission_fee_vouchers', { currency: currency() });
  await addColumns(queryInterface, 'program_admission_sessions', {
    offer_validity_days: uint(false, 7),
    waitlist_enabled: bool(true),
    auto_promote_waitlist: bool(true),
    application_fee_currency: currency(),
    international_application_fee: money(true),
    strict_admission_controls: bool(true),
  });
  // Offerings that already exist keep their current behaviour until an administrator opts in.
  await queryInterface.sequelize.query('UPDATE program_admission_sessions SET strict_admission_controls = 0', { type: QueryTypes.BULKUPDATE });

  await createTable(queryInterface, 'international_applicant_details', {
    id: idColumn, application_id: { ...fk('admission_applications', false, 'CASCADE'), unique: true },
    nationality_country: { type: DataTypes.CHAR(2), allowNull: true }, passport_number: str(40), passport_issue_date: date(), passport_expiry_date: date(), passport_issuing_country: { type: DataTypes.CHAR(2), allowNull: true },
    country_of_residence: { type: DataTypes.CHAR(2), allowNull: true },
    visa_status: enumOf(['NOT_REQUIRED', 'NOT_STARTED', 'APPLIED', 'ISSUED', 'REFUSED', 'EXPIRED'], false, 'NOT_STARTED'), visa_type: str(60), visa_number: str(60), visa_issue_date: date(), visa_expiry_date: date(),
    embassy_noc_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED'], false, 'PENDING'), hec_noc_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'ISSUED', 'REJECTED'], false, 'PENDING'),
    equivalence_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED', 'REJECTED'], false, 'PENDING'), equivalence_body: enumOf(['NONE', 'IBCC', 'HEC'], false, 'NONE'), equivalence_certificate_number: str(60), equivalence_due_date: date(),
    english_test_type: enumOf(['NONE', 'IELTS', 'TOEFL', 'DET', 'PTE', 'SAT_EBRW', 'MOI_LETTER', 'EXEMPT'], false, 'NONE'), english_score: { type: DataTypes.DECIMAL(5, 1), allowNull: true }, english_test_date: date(), english_exemption_reason: str(255),
    standardized_test_type: str(30), standardized_test_score: { type: DataTypes.DECIMAL(7, 2), allowNull: true },
    funding_source: enumOf(['SELF', 'FAMILY', 'GOVERNMENT_SCHOLARSHIP', 'EMBASSY', 'EMPLOYER', 'OTHER'], false, 'SELF'), sponsor_name: str(180),
    medical_clearance_status: enumOf(['NOT_REQUIRED', 'PENDING', 'SUBMITTED', 'VERIFIED'], false, 'PENDING'), translation_notarised: bool(false),
    undertaking_signed_at: dateTime(), arrival_date: date(), residence_permit_expiry: date(), notes: text(), ...timestamps,
  }, [{ fields: ['passport_number'], name: 'idx_international_passport' }]);

  await createTable(queryInterface, 'admission_conditions', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), condition_type: enumOf(CONDITION_TYPES), title: str(180, false), description: text(),
    required_before: enumOf(['OFFER', 'ENROLLMENT', 'CLASSES_START']), deadline: date(),
    status: enumOf(['PENDING', 'SUBMITTED', 'VERIFIED', 'WAIVED', 'FAILED', 'EXPIRED'], false, 'PENDING'), auto_generated: bool(false),
    resolved_by: actor(), resolved_at: dateTime(), resolution_notes: text(), created_by: actor(), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_condition_application_status' }, { fields: ['deadline', 'status'], name: 'idx_condition_deadline_status' }, { fields: ['application_id', 'condition_type', 'title'], name: 'uq_condition_application_type_title', unique: true }]);

  await createTable(queryInterface, 'admission_inquiries', {
    id: idColumn, reference: { ...str(30, false), unique: true }, full_name: str(150, false), phone: str(30), email: str(190), applicant_type: enumOf(APPLICANT_TYPES, false, 'DOMESTIC'), nationality: str(80),
    program_interest_id: fk('programs', true, 'SET NULL'), admission_session_id: fk('admission_sessions', true, 'SET NULL'),
    source: enumOf(['WALK_IN', 'PHONE', 'EMAIL', 'EDUCATION_FAIR', 'SOCIAL_MEDIA', 'REFERRAL', 'AGENT', 'OTHER'], false, 'WALK_IN'), referred_by: str(150), notes: text(),
    status: enumOf(['NEW', 'CONTACTED', 'FOLLOW_UP', 'CONVERTED', 'LOST'], false, 'NEW'), next_follow_up_at: dateTime(), handled_by: actor(), converted_application_id: fk('admission_applications', true, 'SET NULL'), created_by: actor(), ...timestamps,
  }, [{ fields: ['status', 'next_follow_up_at'], name: 'idx_inquiry_status_followup' }, { fields: ['phone'], name: 'idx_inquiry_phone' }]);

  await createTable(queryInterface, 'admission_duplicate_flags', {
    id: idColumn, application_id: fk('admission_applications', false, 'CASCADE'), matched_application_id: fk('admission_applications', true, 'CASCADE'), matched_user_id: fk('users', true, 'CASCADE'),
    match_type: enumOf(['CNIC', 'B_FORM', 'PASSPORT', 'PHONE_DOB', 'EMAIL']), match_value_masked: str(60),
    status: enumOf(['OPEN', 'CLEARED', 'CONFIRMED_DUPLICATE'], false, 'OPEN'), resolved_by: actor(), resolved_at: dateTime(), resolution_notes: text(), ...timestamps,
  }, [{ fields: ['application_id', 'status'], name: 'idx_duplicate_application_status' }, { fields: ['application_id', 'matched_application_id', 'matched_user_id', 'match_type'], name: 'uq_duplicate_match', unique: true }]);

  await createTable(queryInterface, 'admission_settings', {
    id: { type: DataTypes.TINYINT.UNSIGNED, primaryKey: true }, default_offer_validity_days: uint(false, 7), passport_minimum_validity_months: uint(false, 6), minor_age_years: uint(false, 18),
    one_acceptance_per_applicant: bool(true), allow_self_approval: bool(false), equivalence_deadline_days: uint(false, 60), default_deadline_grace_days: uint(false, 0),
    admin_adjustment_authority_percent: percent(false, 25), refund_approval_threshold: money(false, 0), condition_templates: json(), updated_by: actor(), ...timestamps,
  });
  await queryInterface.sequelize.query("INSERT IGNORE INTO admission_settings (id, default_offer_validity_days, passport_minimum_validity_months, minor_age_years, one_acceptance_per_applicant, allow_self_approval, equivalence_deadline_days, default_deadline_grace_days, admin_adjustment_authority_percent, refund_approval_threshold, created_at, updated_at) VALUES (1, 7, 6, 18, 1, 0, 60, 0, 25, 0, NOW(), NOW())", { type: QueryTypes.INSERT });
  void createdOnly; void json;
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['admission_settings', 'admission_duplicate_flags', 'admission_inquiries', 'admission_conditions', 'international_applicant_details']);
  await dropColumns(queryInterface, 'program_admission_sessions', ['strict_admission_controls', 'international_application_fee', 'application_fee_currency', 'auto_promote_waitlist', 'waitlist_enabled', 'offer_validity_days']);
  await dropColumns(queryInterface, 'admission_fee_vouchers', ['currency']);
  await dropColumns(queryInterface, 'academic_records', ['expected_result_date', 'result_status']);
  await dropColumns(queryInterface, 'application_documents', ['hard_copy_location', 'hard_copy_received_at', 'expires_at', 'verification_mode']);
  await queryInterface.removeIndex('admission_applications', 'idx_application_type_category').catch(() => undefined);
  await queryInterface.removeIndex('admission_applications', 'uq_application_paper_form').catch(() => undefined);
  await dropColumns(queryInterface, 'admission_applications', ['inquiry_id', 'preference_rank', 'received_by', 'received_at', 'paper_form_number', 'intake_channel', 'entry_semester_number', 'entry_type', 'admission_category', 'applicant_type']);
}
