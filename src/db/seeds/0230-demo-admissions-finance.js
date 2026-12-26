import { QueryTypes } from 'sequelize';
import { idsByCode, insert, isEmpty } from './helpers.js';

/** Development demo data: open admission cycle, eligibility, fee structures, scholarship schemes. */
export const productionSafe = false;

// per-semester tuition by programme code
const tuition = {
  BSCS: 165000, BSAI: 175000, BSSE: 165000, BSEE: 170000, BBA: 150000, BSAF: 145000,
  BSMATH: 95000, BSPHY: 95000, BSENG: 90000, BSPSY: 110000, BSPH: 110000, MSCS: 140000, MBA: 160000, PHDCS: 120000,
};

const scholarships = [
  ['MERIT', 'Chancellor\'s Merit Scholarship', 'merit', 'University endowment', 'percent', 100, 'Full tuition waiver for the top achievers in each programme\'s merit list.', 'Top 3 positions in the admission merit list of each programme.', 'Awarded automatically at admission — no separate application.', 3.5],
  ['MERIT50', 'Dean\'s Merit Scholarship', 'merit', 'University endowment', 'percent', 50, 'Half tuition for applicants with outstanding academic records.', 'Aggregate of 85% or above in the admission merit calculation.', 'Awarded automatically at admission.', 3.3],
  ['NEED', 'Need-Based Financial Aid', 'need_based', 'Northbridge Aid Fund', 'percent', 75, 'Up to 75% tuition support for talented students from low-income families.', 'Family income below PKR 100,000 per month; verified documents required.', 'Apply through the Student Portal within four weeks of the semester start.', 2.5],
  ['HEC_NB', 'HEC Need-Based Scholarship', 'external', 'Higher Education Commission', 'percent', 100, 'Tuition and stipend funded by HEC for deserving undergraduate students.', 'Pakistani nationals in BS programmes meeting HEC need criteria.', 'Apply when HEC announces the annual call; the Financial Aid Office assists.', 2.0],
  ['SPORTS', 'Sports Scholarship', 'sports', 'University endowment', 'percent', 50, 'For students representing the province or country in recognised sports.', 'National or provincial representation in the last two years; trials required.', 'Apply with certificates to the Directorate of Sports.', 2.5],
  ['HAFIZ', 'Hafiz-e-Quran Scholarship', 'hafiz', 'University endowment', 'percent', 25, 'Tuition support for Huffaz, alongside the admission merit benefit.', 'Certified Hafiz-e-Quran; recitation test by the panel.', 'Select the Hafiz quota in your admission application.', 2.0],
  ['EMP_WARD', 'Employee Ward Concession', 'employee_ward', 'University', 'percent', 50, 'Tuition concession for children of Northbridge employees.', 'Child of a permanent university employee.', 'Apply through HR with the employee\'s reference.', 2.0],
];

export async function run(sequelize) {
  if (!(await isEmpty(sequelize, 'admission_cycles'))) return;
  const programIds = await idsByCode(sequelize, 'programs');
  const feeHeadIds = await idsByCode(sequelize, 'fee_heads');
  const [spring] = await sequelize.query("SELECT id FROM terms WHERE code = 'SP27'", { type: QueryTypes.SELECT });

  const ruleSets = {
    UG_SCIENCE: ['Undergraduate — science & computing', [['matric', 60, null, 'Matric / O-levels'], ['intermediate', 50, ['Mathematics'], 'FSc Pre-Engineering or ICS (Mathematics required); A-levels with Mathematics']]],
    UG_ENGINEERING: ['Undergraduate — engineering (PEC)', [['matric', 60, null, 'Matric / O-levels'], ['intermediate', 60, ['Mathematics', 'Physics'], 'FSc Pre-Engineering with Mathematics and Physics']]],
    UG_GENERAL: ['Undergraduate — general', [['matric', 50, null, 'Matric / O-levels'], ['intermediate', 45, null, 'Intermediate in any discipline / A-levels']]],
    UG_HEALTH: ['Undergraduate — health sciences', [['matric', 60, null, 'Matric / O-levels'], ['intermediate', 55, ['Biology'], 'FSc Pre-Medical or equivalent with Biology']]],
    GRAD: ['Graduate (MS / MBA)', [['bachelor', 55, null, '16 years of education (BS 4-year) with minimum CGPA 2.50, relevant discipline']]],
    PHD: ['Doctoral', [['bachelor', 60, null, 'MS / MPhil (18 years) with minimum CGPA 3.00 and HEC-approved GAT Subject']]],
  };
  const ruleSetIds = {};
  for (const [key, [name, rules]] of Object.entries(ruleSets)) {
    ruleSetIds[key] = await insert(sequelize, 'eligibility_rule_sets', { name });
    for (const [qualificationLevel, minPercent, requiredSubjects, note] of rules) {
      await insert(sequelize, 'eligibility_rules', { ruleSetId: ruleSetIds[key], qualificationLevel, minPercent, requiredSubjects, note });
    }
  }
  const ruleFor = (code) => ({
    BSCS: 'UG_SCIENCE', BSAI: 'UG_SCIENCE', BSSE: 'UG_SCIENCE', BSMATH: 'UG_SCIENCE', BSPHY: 'UG_SCIENCE', BSEE: 'UG_ENGINEERING',
    BSPH: 'UG_HEALTH', MSCS: 'GRAD', MBA: 'GRAD', PHDCS: 'PHD',
  }[code] ?? 'UG_GENERAL');

  const cycleId = await insert(sequelize, 'admission_cycles', {
    code: 'SP27', name: 'Spring 2027 Admissions', intakeTermId: spring.id, opensAt: '2026-11-30 19:00:00', closesAt: '2027-01-20 18:59:59', // 1 Dec 00:00 to 20 Jan 23:59 in Asia/Karachi (stored as UTC)
   
    testDate: '2027-01-24', meritListDate: '2027-01-30', classesStartOn: '2027-02-08', applicationFee: 3000, status: 'open',
  });
  for (const [code, programId] of Object.entries(programIds)) {
    if (code === 'BSEE' || code === 'BSPHY') continue; // not offered in spring intake
    await insert(sequelize, 'admission_cycle_programs', {
      cycleId, programId, totalSeats: code.startsWith('PHD') ? 10 : code.startsWith('M') ? 40 : 100,
      requiresTest: true, requiresInterview: code.startsWith('M') || code.startsWith('PHD'), eligibilityRuleSetId: ruleSetIds[ruleFor(code)], status: 'open',
    });
  }

  for (const [code, programId] of Object.entries(programIds)) {
    const structureId = await insert(sequelize, 'fee_structures', { programId, name: `${code} fee structure 2026-27`, basis: 'per_term', academicYearLabel: '2026-27', status: 'approved' });
    const lines = [['ADMISSION', 25000], ['SECURITY', 15000], ['TUITION', tuition[code] ?? 120000], ['REGISTRATION', 5000], ['EXAM', 6000], ['LIBRARY', 3000], ['STUDENT_ACTIVITY', 2500]];
    for (const [head, amount] of lines) await insert(sequelize, 'fee_structure_lines', { feeStructureId: structureId, feeHeadId: feeHeadIds[head], amount });
  }

  for (const [code, name, schemeType, fundingSource, valueType, value, summary, eligibility, howToApply, renewalMinCgpa] of scholarships) {
    await insert(sequelize, 'scholarship_schemes', { code, name, schemeType, fundingSource, valueType, value, summary, eligibility, howToApply, renewalMinCgpa, isPublic: true, status: 'active' });
  }
}
