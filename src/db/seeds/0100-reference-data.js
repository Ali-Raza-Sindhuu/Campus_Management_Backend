import { QueryTypes } from 'sequelize';
import { insert, isEmpty } from './helpers.js';

/** Reference data needed in every environment. */
export const productionSafe = true;

export async function run(sequelize) {
  if (await isEmpty(sequelize, 'degree_levels')) {
    const levels = [
      ['ASSOC', 'Associate Degree', 14, 2, 3, 66],
      ['BS', 'Bachelor of Science (BS)', 16, 4, 6, 124],
      ['BBA', 'Bachelor of Business Administration', 16, 4, 6, 124],
      ['MS', 'Master of Science (MS / MPhil)', 18, 2, 4, 30],
      ['MBA', 'Master of Business Administration', 18, 2, 4, 36],
      ['PHD', 'Doctor of Philosophy (PhD)', 20, 3, 8, 18],
    ];
    for (const [index, [code, name, hecLevel, minYears, maxYears, minCreditHours]] of levels.entries()) {
      await insert(sequelize, 'degree_levels', { code, name, hecLevel, minYears, maxYears, minCreditHours, sortOrder: index });
    }
  }

  // Default grading scheme (common HEC 4.00 table) and academic policies — docs/13 §4.1 rules G1–G6, P1–P4.
  if (await isEmpty(sequelize, 'grading_schemes')) {
    const schemeId = await insert(sequelize, 'grading_schemes', { code: 'UG-HEC', name: 'HEC 4.00 scale (undergraduate)', isDefault: true });
    const bands = [['A', 85, 100, 4.0], ['A-', 80, 84, 3.66], ['B+', 75, 79, 3.33], ['B', 71, 74, 3.0], ['B-', 68, 70, 2.66], ['C+', 64, 67, 2.33],
      ['C', 61, 63, 2.0], ['C-', 58, 60, 1.66], ['D+', 54, 57, 1.3], ['D', 50, 53, 1.0], ['F', 0, 49, 0]];
    for (const [letter, minPercent, maxPercent, gradePoint] of bands) {
      await insert(sequelize, 'grading_scheme_bands', { gradingSchemeId: schemeId, letter, minPercent, maxPercent, gradePoint, isPassing: letter !== 'F' });
    }
  }
  if (await isEmpty(sequelize, 'academic_policies')) {
    const policies = [['PROBATION_CGPA', 2.0], ['DISMISSAL_CGPA', 1.5], ['MAX_CREDITS_PER_TERM', 21], ['MIN_CREDITS_PER_TERM', 12],
      ['MIN_ATTENDANCE_PERCENT', 75], ['REPEAT_RULES', { maxAttempts: 3, repeatBelowGrade: 'C', gradeCounted: 'best' }]];
    for (const [code, value] of policies) await insert(sequelize, 'academic_policies', { code, value: JSON.stringify(value), effectiveFrom: '2025-09-01' });
  }

  // Bell schedule (docs/13 §5.1 S15): six 80-minute periods, 10-minute breaks; a 3-hour lab takes two periods.
  if (await isEmpty(sequelize, 'teaching_periods')) {
    const periods = [['P1', '08:00', '09:20'], ['P2', '09:30', '10:50'], ['P3', '11:00', '12:20'], ['P4', '12:30', '13:50'], ['P5', '14:00', '15:20'], ['P6', '15:30', '16:50']];
    for (const [index, [code, startTime, endTime]] of periods.entries()) await insert(sequelize, 'teaching_periods', { code, startTime, endTime, sortOrder: index + 1 });
  }

  // Standard heads by code: migration 0044 already adds its own heads, so "table is empty" is not a safe test on a new install.
  {
    const heads = [
      ['ADMISSION', 'Admission fee', false, true],
      ['SECURITY', 'Security deposit (refundable)', true, true],
      ['TUITION', 'Tuition fee', false, false],
      ['REGISTRATION', 'Registration fee', false, false],
      ['EXAM', 'Examination fee', false, false],
      ['LIBRARY', 'Library fee', false, false],
      ['STUDENT_ACTIVITY', 'Student activities & sports', false, false],
    ];
    const existing = new Set((await sequelize.query('SELECT code FROM fee_heads', { type: QueryTypes.SELECT })).map((row) => row.code));
    for (const [index, [code, name, isRefundable, isOneTime]] of heads.entries()) {
      if (!existing.has(code)) await insert(sequelize, 'fee_heads', { code, name, isRefundable, isOneTime, sortOrder: index });
    }
    // Same ledger mapping as migration 0044 (docs/13 F2), for heads created after it ran.
    const headAccounts = { TUITION: '4110', ADMISSION: '4120', SECURITY: '2120', REGISTRATION: '4130', EXAM: '4130', LIBRARY: '4140', STUDENT_ACTIVITY: '4140' };
    for (const [code, account] of Object.entries(headAccounts)) {
      await sequelize.query('UPDATE fee_heads h JOIN chart_of_accounts a ON a.code = :account SET h.gl_account_id = a.id WHERE h.code = :code AND h.gl_account_id IS NULL', { replacements: { account, code } });
    }
  }

  if (await isEmpty(sequelize, 'features')) {
    const features = [
      ['PROJECTOR', 'Multimedia projector', 'projector'],
      ['AC', 'Air conditioning', 'snowflake'],
      ['SMART_BOARD', 'Smart board', 'presentation'],
      ['LAB_PC', 'Lab workstations', 'monitor'],
      ['SOUND', 'Sound system', 'speaker'],
      ['WIFI', 'High-speed Wi-Fi', 'wifi'],
      ['VIDEO_CONF', 'Video conferencing', 'video'],
    ];
    for (const [code, name, icon] of features) await insert(sequelize, 'features', { code, name, icon });
  }

  if (await isEmpty(sequelize, 'designations')) {
    const designations = [
      ['PROF', 'Professor', 'teaching'],
      ['ASSOC_PROF', 'Associate Professor', 'teaching'],
      ['ASST_PROF', 'Assistant Professor', 'teaching'],
      ['LECTURER', 'Lecturer', 'teaching'],
      ['LAB_ENGINEER', 'Lab Engineer', 'teaching'],
      ['OFFICER', 'Officer', 'non_teaching'],
      ['ASSISTANT', 'Assistant', 'non_teaching'],
    ];
    for (const [code, title, category] of designations) await insert(sequelize, 'designations', { code, title, category });
  }
}
