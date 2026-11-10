/**
 * HEC compliance evaluation for a curriculum version.
 *
 * Pure functions only (no database access) so the same logic serves the admin compliance endpoint,
 * the curriculum validation endpoint and unit tests. The rule values come from
 * programme_structure_rules; a null rule value means "not constrained" and the check is skipped.
 *
 * Credit counting conventions:
 *  - An allocation counts credits_override, otherwise the course credit hours.
 *  - Elective groups count their required_credits once (students choose among the listed courses),
 *    falling back to the sum of the listed courses when required_credits is 0.
 *  - REMEDIAL and NON_CREDIT allocations never count towards degree credits.
 *  - General education = GENERAL_EDUCATION + UNIVERSITY_CORE.
 *  - Major/domain = CORE + MAJOR + DOMAIN_CORE + DOMAIN_ELECTIVE + ELECTIVE.
 *  - Interdisciplinary/allied = INTERDISCIPLINARY + SUPPORTING.
 */
export type Classification = 'CORE' | 'MAJOR' | 'GENERAL_EDUCATION' | 'ELECTIVE' | 'UNIVERSITY_CORE' | 'SUPPORTING' | 'INTERDISCIPLINARY' | 'DOMAIN_CORE' | 'DOMAIN_ELECTIVE' | 'CAPSTONE' | 'INTERNSHIP' | 'THESIS' | 'REMEDIAL' | 'NON_CREDIT';
export type CheckStatus = 'PASS' | 'FAIL' | 'WARN' | 'SKIPPED';

export interface ComplianceCourse { courseId: number; classification: string; credits: number; electiveGroupId: number | null; courseType?: string | null }
export interface ComplianceElectiveGroup { id: number; requiredCredits: number }
export interface ComplianceSemester { semesterNumber: number; name: string; typicalSeason: string; courses: ComplianceCourse[]; electiveGroups: ComplianceElectiveGroup[] }
export interface ComplianceRule {
  code: string; name: string; enforcementMode: 'ADVISORY' | 'STRICT'; assessmentSystem: string;
  minimumRegularSemesters: number | null; maximumRegularSemesters: number | null; maximumCompletionSemesters: number | null;
  minimumCreditHours: number | null; maximumCreditHours: number | null;
  generalEducationMinimumCredits: number | null; generalEducationCompletionSemester: number | null;
  majorMinimumCredits: number | null; majorMaximumCredits: number | null; interdisciplinaryMinimumCredits: number | null;
  courseworkMinimumCredits: number | null; thesisMinimumCredits: number | null; capstoneCredits: number | null; internshipCredits: number | null;
  regularLoadMinimum: number | null; regularLoadMaximum: number | null; regularLoadExceptionMaximum: number | null;
  summerLoadMaximum: number | null; summerRegularCoursesAllowed: boolean; minimumGraduationCgpa: number | null;
}
export interface ComplianceProgram { totalSemesters: number | null; creditHours: number | null }
export interface ComplianceCheck { code: string; status: CheckStatus; message: string; expected?: unknown; actual?: unknown; semesterNumber?: number }
export interface ComplianceTotals {
  totalCredits: number; courseworkCredits: number; thesisCredits: number; generalEducationCredits: number; majorCredits: number; interdisciplinaryCredits: number; capstoneCredits: number; internshipCredits: number;
  generalEducationCreditsWithinWindow: number | null; regularSemesterCount: number; summerSemesterCount: number; byClassification: Record<string, number>; semesterCredits: Array<{ semesterNumber: number; credits: number }>;
}
export interface ComplianceResult { ruleCode: string | null; ruleName: string | null; enforcementMode: 'ADVISORY' | 'STRICT' | null; minimumGraduationCgpa: number | null; totals: ComplianceTotals; checks: ComplianceCheck[]; failures: ComplianceCheck[]; warnings: ComplianceCheck[]; compliant: boolean }

const NON_COUNTING = new Set(['REMEDIAL', 'NON_CREDIT']);
const GENERAL = new Set(['GENERAL_EDUCATION', 'UNIVERSITY_CORE']);
const MAJOR = new Set(['CORE', 'MAJOR', 'DOMAIN_CORE', 'DOMAIN_ELECTIVE', 'ELECTIVE']);
const INTERDISCIPLINARY = new Set(['INTERDISCIPLINARY', 'SUPPORTING']);

interface CountedItem { classification: string; credits: number; courseType?: string | null }
function countedItems(semester: ComplianceSemester): CountedItem[] {
  const items: CountedItem[] = [];
  const groups = new Map(semester.electiveGroups.map((group) => [group.id, group]));
  const groupedCredits = new Map<number, { listed: number; classification: string }>();
  for (const course of semester.courses) {
    if (NON_COUNTING.has(course.classification)) continue;
    if (course.electiveGroupId != null && groups.has(course.electiveGroupId)) {
      const entry = groupedCredits.get(course.electiveGroupId) ?? { listed: 0, classification: course.classification };
      entry.listed += course.credits;
      groupedCredits.set(course.electiveGroupId, entry);
    } else items.push({ classification: course.classification, credits: course.credits, courseType: course.courseType });
  }
  for (const [groupId, entry] of groupedCredits) {
    const required = groups.get(groupId)?.requiredCredits ?? 0;
    items.push({ classification: entry.classification, credits: required > 0 ? required : entry.listed });
  }
  return items;
}
const sum = (items: CountedItem[], predicate: (item: CountedItem) => boolean): number => items.filter(predicate).reduce((total, item) => total + item.credits, 0);
const isCapstone = (item: CountedItem): boolean => item.classification === 'CAPSTONE' || item.courseType === 'CAPSTONE';
const isInternship = (item: CountedItem): boolean => item.classification === 'INTERNSHIP' || item.courseType === 'INTERNSHIP';
const isThesis = (item: CountedItem): boolean => item.classification === 'THESIS' || item.courseType === 'THESIS';

export function computeTotals(semesters: ComplianceSemester[], generalEducationWindow: number | null = null): ComplianceTotals {
  const byClassification: Record<string, number> = {};
  let total = 0; let thesis = 0; let general = 0; let major = 0; let interdisciplinary = 0; let capstone = 0; let internship = 0; let generalInWindow = 0;
  const semesterCredits: ComplianceTotals['semesterCredits'] = [];
  for (const semester of [...semesters].sort((a, b) => a.semesterNumber - b.semesterNumber)) {
    const items = countedItems(semester);
    const credits = sum(items, () => true);
    semesterCredits.push({ semesterNumber: semester.semesterNumber, credits });
    total += credits;
    for (const item of items) byClassification[item.classification] = (byClassification[item.classification] ?? 0) + item.credits;
    thesis += sum(items, isThesis); capstone += sum(items, isCapstone); internship += sum(items, isInternship);
    const generalCredits = sum(items, (item) => GENERAL.has(item.classification));
    general += generalCredits;
    if (generalEducationWindow != null && semester.semesterNumber <= generalEducationWindow) generalInWindow += generalCredits;
    major += sum(items, (item) => MAJOR.has(item.classification) && !isCapstone(item) && !isInternship(item) && !isThesis(item));
    interdisciplinary += sum(items, (item) => INTERDISCIPLINARY.has(item.classification));
  }
  return {
    totalCredits: total, courseworkCredits: total - thesis, thesisCredits: thesis, generalEducationCredits: general, majorCredits: major, interdisciplinaryCredits: interdisciplinary,
    capstoneCredits: capstone, internshipCredits: internship, generalEducationCreditsWithinWindow: generalEducationWindow == null ? null : generalInWindow,
    regularSemesterCount: semesters.filter((semester) => semester.typicalSeason !== 'SUMMER').length, summerSemesterCount: semesters.filter((semester) => semester.typicalSeason === 'SUMMER').length,
    byClassification, semesterCredits,
  };
}

function range(code: string, label: string, actual: number, min: number | null, max: number | null, unit: string): ComplianceCheck {
  if (min == null && max == null) return { code, status: 'SKIPPED', message: `${label}: no HEC range configured` };
  if (min != null && actual < min) return { code, status: 'FAIL', message: `${label} is ${actual} ${unit}; at least ${min} required`, expected: { min, max }, actual };
  if (max != null && actual > max) return { code, status: 'FAIL', message: `${label} is ${actual} ${unit}; at most ${max} allowed`, expected: { min, max }, actual };
  return { code, status: 'PASS', message: `${label} is ${actual} ${unit}`, expected: { min, max }, actual };
}
function minimum(code: string, label: string, actual: number, min: number | null, unit = 'credit hours'): ComplianceCheck {
  if (min == null) return { code, status: 'SKIPPED', message: `${label}: no HEC minimum configured` };
  return actual >= min ? { code, status: 'PASS', message: `${label} is ${actual} ${unit}`, expected: { min }, actual } : { code, status: 'FAIL', message: `${label} is ${actual} ${unit}; at least ${min} required`, expected: { min }, actual };
}

export function evaluateHecCompliance(input: { program: ComplianceProgram; rule: ComplianceRule | null; semesters: ComplianceSemester[] }): ComplianceResult {
  const { program, rule, semesters } = input;
  const totals = computeTotals(semesters, rule?.generalEducationCompletionSemester ?? null);
  if (!rule) {
    const skipped: ComplianceCheck = { code: 'NO_STRUCTURE_RULE', status: 'SKIPPED', message: 'No published programme structure rule applies to this programme degree type; structure is institution-defined.' };
    return { ruleCode: null, ruleName: null, enforcementMode: null, minimumGraduationCgpa: null, totals, checks: [skipped], failures: [], warnings: [], compliant: true };
  }
  const checks: ComplianceCheck[] = [];
  checks.push(range('SEMESTER_COUNT', 'Number of regular semesters', totals.regularSemesterCount, rule.minimumRegularSemesters, rule.maximumRegularSemesters, 'semesters'));
  if (program.totalSemesters != null && program.totalSemesters !== totals.regularSemesterCount) checks.push({ code: 'PROGRAM_SEMESTERS_MISMATCH', status: 'WARN', message: `Programme declares ${program.totalSemesters} semesters but the curriculum defines ${totals.regularSemesterCount}`, expected: program.totalSemesters, actual: totals.regularSemesterCount });
  checks.push(range('TOTAL_CREDIT_HOURS', 'Total credit hours', totals.totalCredits, rule.minimumCreditHours, rule.maximumCreditHours, 'credit hours'));
  if (program.creditHours != null && program.creditHours !== totals.totalCredits) checks.push({ code: 'PROGRAM_CREDITS_MISMATCH', status: 'WARN', message: `Programme declares ${program.creditHours} credit hours but the curriculum totals ${totals.totalCredits}`, expected: program.creditHours, actual: totals.totalCredits });
  if (rule.generalEducationMinimumCredits != null) {
    checks.push(minimum('GENERAL_EDUCATION', 'General education', totals.generalEducationCredits, rule.generalEducationMinimumCredits));
    if (rule.generalEducationCompletionSemester != null) {
      const within = totals.generalEducationCreditsWithinWindow ?? 0;
      checks.push(within >= rule.generalEducationMinimumCredits
        ? { code: 'GENERAL_EDUCATION_TIMING', status: 'PASS', message: `${within} general education credit hours fall within semesters 1-${rule.generalEducationCompletionSemester}`, expected: { min: rule.generalEducationMinimumCredits, bySemester: rule.generalEducationCompletionSemester }, actual: within }
        : { code: 'GENERAL_EDUCATION_TIMING', status: 'FAIL', message: `Only ${within} general education credit hours fall within semesters 1-${rule.generalEducationCompletionSemester}; ${rule.generalEducationMinimumCredits} required`, expected: { min: rule.generalEducationMinimumCredits, bySemester: rule.generalEducationCompletionSemester }, actual: within });
    }
  }
  if (rule.majorMinimumCredits != null || rule.majorMaximumCredits != null) checks.push(range('MAJOR_CREDITS', 'Major / domain credit hours', totals.majorCredits, rule.majorMinimumCredits, rule.majorMaximumCredits, 'credit hours'));
  if (rule.interdisciplinaryMinimumCredits != null) checks.push(minimum('INTERDISCIPLINARY', 'Interdisciplinary / allied', totals.interdisciplinaryCredits, rule.interdisciplinaryMinimumCredits));
  if (rule.courseworkMinimumCredits != null) checks.push(minimum('COURSEWORK', 'Coursework', totals.courseworkCredits, rule.courseworkMinimumCredits));
  if (rule.thesisMinimumCredits != null) {
    // MS/MPhil may be completed with 30 credit hours of coursework instead of a thesis.
    const allCourseworkRoute = rule.minimumCreditHours != null && totals.courseworkCredits >= rule.minimumCreditHours && rule.courseworkMinimumCredits != null && rule.courseworkMinimumCredits < rule.minimumCreditHours && rule.thesisMinimumCredits <= 6;
    if (totals.thesisCredits >= rule.thesisMinimumCredits) checks.push({ code: 'THESIS', status: 'PASS', message: `Thesis / research is ${totals.thesisCredits} credit hours`, expected: { min: rule.thesisMinimumCredits }, actual: totals.thesisCredits });
    else if (allCourseworkRoute) checks.push({ code: 'THESIS', status: 'PASS', message: `No thesis, but ${totals.courseworkCredits} coursework credit hours satisfy the all-coursework route`, expected: { min: rule.thesisMinimumCredits }, actual: totals.thesisCredits });
    else checks.push({ code: 'THESIS', status: 'FAIL', message: `Thesis / research is ${totals.thesisCredits} credit hours; at least ${rule.thesisMinimumCredits} required`, expected: { min: rule.thesisMinimumCredits }, actual: totals.thesisCredits });
  }
  if (rule.capstoneCredits != null) checks.push(minimum('CAPSTONE', 'Capstone project', totals.capstoneCredits, rule.capstoneCredits));
  if (rule.internshipCredits != null) checks.push(minimum('INTERNSHIP', 'Internship', totals.internshipCredits, rule.internshipCredits));

  const loadMax = rule.regularLoadMaximum; const loadMin = rule.regularLoadMinimum; const exceptionMax = rule.regularLoadExceptionMaximum ?? rule.regularLoadMaximum;
  const lastRegular = Math.max(0, ...semesters.filter((semester) => semester.typicalSeason !== 'SUMMER').map((semester) => semester.semesterNumber));
  for (const semester of semesters) {
    const credits = totals.semesterCredits.find((item) => item.semesterNumber === semester.semesterNumber)?.credits ?? 0;
    if (semester.typicalSeason === 'SUMMER') {
      if (!rule.summerRegularCoursesAllowed) checks.push({ code: 'SUMMER_SEMESTER_IN_PLAN', status: 'WARN', semesterNumber: semester.semesterNumber, message: `Semester ${semester.semesterNumber} is planned for the summer term, but HEC summer sessions are meant for deficiency, failure or repeat courses`, actual: 'SUMMER' });
      if (rule.summerLoadMaximum != null && credits > rule.summerLoadMaximum) checks.push({ code: 'SUMMER_LOAD', status: 'FAIL', semesterNumber: semester.semesterNumber, message: `Summer semester ${semester.semesterNumber} carries ${credits} credit hours; at most ${rule.summerLoadMaximum} allowed`, expected: { max: rule.summerLoadMaximum }, actual: credits });
      continue;
    }
    if (loadMax != null && credits > loadMax) {
      const exceeds = exceptionMax != null && credits > exceptionMax;
      checks.push({ code: 'SEMESTER_LOAD', status: exceeds ? 'FAIL' : 'WARN', semesterNumber: semester.semesterNumber, message: exceeds ? `Semester ${semester.semesterNumber} carries ${credits} credit hours; even with approval at most ${exceptionMax} are allowed` : `Semester ${semester.semesterNumber} carries ${credits} credit hours, above the normal maximum of ${loadMax}; this needs a programme-specific approval`, expected: { min: loadMin, max: loadMax, exceptionMax }, actual: credits });
    } else if (loadMin != null && credits < loadMin && !(semester.semesterNumber === lastRegular && lastRegular > 1)) {
      checks.push({ code: 'SEMESTER_LOAD', status: 'WARN', semesterNumber: semester.semesterNumber, message: `Semester ${semester.semesterNumber} carries ${credits} credit hours, below the normal minimum of ${loadMin}`, expected: { min: loadMin, max: loadMax }, actual: credits });
    }
  }
  if (!checks.some((check) => check.code === 'SEMESTER_LOAD' || check.code === 'SUMMER_LOAD') && (loadMax != null || loadMin != null)) checks.push({ code: 'SEMESTER_LOAD', status: 'PASS', message: `Every regular semester is within the normal load of ${loadMin ?? 0}-${loadMax ?? 'unlimited'} credit hours`, expected: { min: loadMin, max: loadMax } });
  const failures = checks.filter((check) => check.status === 'FAIL');
  const warnings = checks.filter((check) => check.status === 'WARN');
  return { ruleCode: rule.code, ruleName: rule.name, enforcementMode: rule.enforcementMode, minimumGraduationCgpa: rule.minimumGraduationCgpa, totals, checks, failures, warnings, compliant: failures.length === 0 };
}

/** Human-readable HEC credit notation, e.g. 3 (2+1). Falls back to the plain number for legacy rows. */
export function formatCreditNotation(credits: number, theory: number, practical: number, isCreditBearing = true): string {
  if (!isCreditBearing || credits === 0) return '0 (non-credit)';
  return theory + practical === credits ? `${credits} (${theory}+${practical})` : String(credits);
}
