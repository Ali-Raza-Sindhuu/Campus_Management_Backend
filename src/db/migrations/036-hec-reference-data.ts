import { QueryTypes, type QueryInterface } from 'sequelize';
import { HEC_DEGREE_TYPES, HEC_EFFECTIVE_FROM, HEC_RULES } from '../../constants/hecReference.js';

/**
 * Idempotent reference data: HEC degree types and published default structure rules.
 * Existing degree types with the same code are kept and only receive a missing award level.
 * Existing degrees without a degree type are linked by a well-known abbreviation.
 */
const LEGACY_DEGREE_ABBREVIATIONS: Record<string, string> = { BS: 'BS4', BBA: 'BS4', BA: 'BS4', BSC: 'BS4', ADP: 'ADP', MS: 'MS', MSC: 'MS', MA: 'MS', MBA: 'MS', MPHIL: 'MPHIL', PHD: 'PHD' };

export async function up(queryInterface: QueryInterface): Promise<void> {
  const sequelize = queryInterface.sequelize;
  const now = new Date();
  for (const type of HEC_DEGREE_TYPES) {
    const existing = await sequelize.query<{ id: number; award_level: string | null }>('SELECT id, award_level FROM degree_types WHERE code = :code', { replacements: { code: type.code }, type: QueryTypes.SELECT });
    if (existing[0]) {
      if (!existing[0].award_level) await sequelize.query('UPDATE degree_types SET award_level = :awardLevel, updated_at = :now WHERE id = :id', { replacements: { awardLevel: type.awardLevel, now, id: existing[0].id }, type: QueryTypes.UPDATE });
      continue;
    }
    await queryInterface.bulkInsert('degree_types', [{ code: type.code, name: type.name, description: type.description, level: type.level, award_level: type.awardLevel, is_degree_granting: type.isDegreeGranting, is_active: true, created_at: now, updated_at: now }]);
  }
  for (const rule of HEC_RULES) {
    const [type] = await sequelize.query<{ id: number }>('SELECT id FROM degree_types WHERE code = :code', { replacements: { code: rule.degreeTypeCode }, type: QueryTypes.SELECT });
    if (!type) continue;
    const [existing] = await sequelize.query<{ id: number }>('SELECT id FROM programme_structure_rules WHERE code = :code OR (degree_type_id = :typeId AND effective_from = :from)', { replacements: { code: rule.code, typeId: type.id, from: HEC_EFFECTIVE_FROM }, type: QueryTypes.SELECT });
    if (existing) continue;
    await queryInterface.bulkInsert('programme_structure_rules', [{
      degree_type_id: type.id, code: rule.code, name: rule.name, description: rule.description, effective_from: HEC_EFFECTIVE_FROM, status: 'PUBLISHED', enforcement_mode: 'ADVISORY',
      entry_qualification: rule.entryQualification, assessment_system: 'SEMESTER', is_credit_bearing: true,
      minimum_regular_semesters: rule.minimumRegularSemesters ?? null, maximum_regular_semesters: rule.maximumRegularSemesters ?? null, maximum_completion_semesters: rule.maximumCompletionSemesters ?? null,
      minimum_credit_hours: rule.minimumCreditHours ?? null, maximum_credit_hours: rule.maximumCreditHours ?? null,
      general_education_minimum_credits: rule.generalEducationMinimumCredits ?? null, general_education_completion_semester: rule.generalEducationCompletionSemester ?? null,
      major_minimum_credits: rule.majorMinimumCredits ?? null, major_maximum_credits: rule.majorMaximumCredits ?? null,
      coursework_minimum_credits: rule.courseworkMinimumCredits ?? null, thesis_minimum_credits: rule.thesisMinimumCredits ?? null,
      capstone_credits: rule.capstoneCredits ?? null, internship_credits: rule.internshipCredits ?? null,
      regular_load_minimum: rule.regularLoadMinimum ?? null, regular_load_maximum: rule.regularLoadMaximum ?? null, regular_load_exception_maximum: rule.regularLoadExceptionMaximum ?? null,
      summer_regular_courses_allowed: false, minimum_graduation_cgpa: rule.minimumGraduationCgpa ?? null, source_note: rule.sourceNote, created_at: now, updated_at: now,
    }]);
  }
  for (const [abbreviation, typeCode] of Object.entries(LEGACY_DEGREE_ABBREVIATIONS)) {
    await sequelize.query('UPDATE degrees d INNER JOIN degree_types t ON t.code = :typeCode SET d.degree_type_id = t.id WHERE d.degree_type_id IS NULL AND UPPER(d.abbreviation) = :abbreviation', { replacements: { typeCode, abbreviation }, type: QueryTypes.BULKUPDATE });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  // Reference rows may already be referenced by programmes or edited by administrators, so they are left in place.
  void queryInterface;
}
