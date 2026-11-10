import { QueryTypes, type QueryInterface } from 'sequelize';
import { DEFAULT_REFUND_POLICY, DEFAULT_STUDENT_ID_FORMAT, FEE_HEAD_SEEDS } from '../../constants/admissionReference.js';

/** Idempotent reference rows: fee heads, a default refund policy and a default student ID format. */
export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize; const now = new Date();
  for (const head of FEE_HEAD_SEEDS) {
    const [existing] = await sequelize.query<{ id: number }>('SELECT id FROM fee_heads WHERE code = :code', { replacements: { code: head.code }, type: QueryTypes.SELECT });
    if (!existing) await queryInterface.bulkInsert('fee_heads', [{ code: head.code, name: head.name, category: head.category, refund_class: head.refundClass, is_scholarship_eligible: head.isScholarshipEligible, display_order: head.displayOrder, is_active: true, created_at: now, updated_at: now }]);
  }
  const [policy] = await sequelize.query<{ id: number }>('SELECT id FROM refund_policies WHERE code = :code', { replacements: { code: DEFAULT_REFUND_POLICY.code }, type: QueryTypes.SELECT });
  if (!policy) await queryInterface.bulkInsert('refund_policies', [{ code: DEFAULT_REFUND_POLICY.code, name: DEFAULT_REFUND_POLICY.name, effective_from: DEFAULT_REFUND_POLICY.effectiveFrom, status: 'PUBLISHED', tuition_schedule: JSON.stringify(DEFAULT_REFUND_POLICY.tuitionSchedule), non_refundable_categories: JSON.stringify(DEFAULT_REFUND_POLICY.nonRefundableCategories), failed_condition_tuition_percent: 100, university_error_refund_all: true, visa_refusal_tuition_percent: 100, deferral_retained_categories: JSON.stringify(DEFAULT_REFUND_POLICY.deferralRetainedCategories), claim_window_days: 365, notes: DEFAULT_REFUND_POLICY.notes, created_at: now, updated_at: now }]);
  const [format] = await sequelize.query<{ id: number }>('SELECT id FROM student_id_formats WHERE code = :code', { replacements: { code: DEFAULT_STUDENT_ID_FORMAT.code }, type: QueryTypes.SELECT });
  if (!format) await queryInterface.bulkInsert('student_id_formats', [{ code: DEFAULT_STUDENT_ID_FORMAT.code, name: DEFAULT_STUDENT_ID_FORMAT.name, template: DEFAULT_STUDENT_ID_FORMAT.template, sequence_scope: DEFAULT_STUDENT_ID_FORMAT.sequenceScope, sequence_start: 1, effective_from: DEFAULT_STUDENT_ID_FORMAT.effectiveFrom, status: 'PUBLISHED', created_at: now, updated_at: now }]);
}
export async function down(queryInterface: QueryInterface): Promise<void> { void queryInterface; }
