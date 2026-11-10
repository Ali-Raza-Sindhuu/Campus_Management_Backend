/**
 * HEC (Higher Education Commission, Pakistan) reference data used to seed degree types and
 * programme structure rules. These are DEFAULTS taken from the HEC Undergraduate Education
 * Policy V1.1 (effective Fall 2023) and the HEC graduate (MS/MPhil/PhD) criteria as adopted by
 * universities. They are editable through the admin API; statutory bodies of the university
 * (academic council, board of studies) remain the authority. Values that differ between
 * universities or could not be confirmed centrally are intentionally left null (not enforced).
 */
export type AwardLevel = 'SHORT_COURSE' | 'CERTIFICATE' | 'DIPLOMA' | 'ASSOCIATE_DEGREE' | 'BACHELOR' | 'POST_GRADUATE_DIPLOMA' | 'MASTER' | 'MPHIL' | 'DOCTORATE';

export interface HecDegreeTypeSeed { code: string; name: string; level: string; awardLevel: AwardLevel; isDegreeGranting: boolean; description: string }
export interface HecRuleSeed {
  code: string; degreeTypeCode: string; name: string; description: string; entryQualification: string; sourceNote: string;
  minimumRegularSemesters?: number; maximumRegularSemesters?: number; maximumCompletionSemesters?: number;
  minimumCreditHours?: number; maximumCreditHours?: number;
  generalEducationMinimumCredits?: number; generalEducationCompletionSemester?: number;
  majorMinimumCredits?: number; majorMaximumCredits?: number;
  courseworkMinimumCredits?: number; thesisMinimumCredits?: number; capstoneCredits?: number; internshipCredits?: number;
  regularLoadMinimum?: number; regularLoadMaximum?: number; regularLoadExceptionMaximum?: number;
  minimumGraduationCgpa?: number;
}

export const HEC_EFFECTIVE_FROM = '2023-08-01';

export const HEC_DEGREE_TYPES: HecDegreeTypeSeed[] = [
  { code: 'SHORT_COURSE', name: 'Short Course (Non-degree)', level: 'NON_DEGREE', awardLevel: 'SHORT_COURSE', isDegreeGranting: false, description: 'Skills, professional and "smart" short courses that end in a certificate of completion. Duration and credit rules are institution-defined.' },
  { code: 'CERTIFICATE', name: 'Certificate', level: 'NON_DEGREE', awardLevel: 'CERTIFICATE', isDegreeGranting: false, description: 'Certificate programmes shorter than a diploma. Structure is institution-defined.' },
  { code: 'DIPLOMA', name: 'Diploma', level: 'NON_DEGREE', awardLevel: 'DIPLOMA', isDegreeGranting: false, description: 'Diploma programmes. Structure is institution-defined.' },
  { code: 'ADP', name: 'Associate Degree (ADP)', level: 'UNDERGRADUATE', awardLevel: 'ASSOCIATE_DEGREE', isDegreeGranting: true, description: 'Two-year, four-semester undergraduate qualification after HSSC (Associate Degree Programme).' },
  { code: 'BS4', name: 'Bachelor (4-Year)', level: 'UNDERGRADUATE', awardLevel: 'BACHELOR', isDegreeGranting: true, description: 'Four-year, eight-semester bachelor degree (BS, BBA, BA and similar) that does not require licensure.' },
  { code: 'BS5', name: 'Bachelor (5-Year, professional)', level: 'UNDERGRADUATE', awardLevel: 'BACHELOR', isDegreeGranting: true, description: 'Five-year professional bachelor degrees whose structure is also governed by a professional council (for example Pharm-D, B.Arch, LLB).' },
  { code: 'PGD', name: 'Post-Graduate Diploma', level: 'POSTGRADUATE', awardLevel: 'POST_GRADUATE_DIPLOMA', isDegreeGranting: false, description: 'Post-graduate diploma. Structure is institution-defined.' },
  { code: 'MS', name: 'Master (MS / MA / MSc / MBA)', level: 'POSTGRADUATE', awardLevel: 'MASTER', isDegreeGranting: true, description: 'Master level degrees after 16 years of education.' },
  { code: 'MPHIL', name: 'Master of Philosophy', level: 'POSTGRADUATE', awardLevel: 'MPHIL', isDegreeGranting: true, description: 'MPhil degrees after 16 years of education.' },
  { code: 'PHD', name: 'Doctor of Philosophy', level: 'DOCTORAL', awardLevel: 'DOCTORATE', isDegreeGranting: true, description: 'Doctoral degrees: coursework, comprehensive examination and research dissertation.' },
];

export const HEC_RULES: HecRuleSeed[] = [
  {
    code: 'HEC-UEP-1.1-ADP', degreeTypeCode: 'ADP', name: 'HEC UEP V1.1 - Associate Degree (ADP)',
    description: 'Four regular semesters, 60-72 credit hours: 30 credit hours of general education and 30-42 credit hours of major courses.',
    entryQualification: 'HSSC (12 years) or equivalent',
    minimumRegularSemesters: 4, maximumRegularSemesters: 4, minimumCreditHours: 60, maximumCreditHours: 72,
    generalEducationMinimumCredits: 30, majorMinimumCredits: 30, majorMaximumCredits: 42,
    regularLoadMinimum: 15, regularLoadMaximum: 18, regularLoadExceptionMaximum: 21, minimumGraduationCgpa: 2.0,
    sourceNote: 'HEC Undergraduate Education Policy V1.1 (Fall 2023). Semester system only: HEC has stopped new admissions to annual-mode or private ADP.',
  },
  {
    code: 'HEC-UEP-1.1-BS4', degreeTypeCode: 'BS4', name: 'HEC UEP V1.1 - Bachelor (4-Year)',
    description: 'Eight regular semesters, 124-144 credit hours. 30 credit hours of general education completed in the first four semesters, plus capstone project and internship (3 credit hours each).',
    entryQualification: 'HSSC (12 years) or equivalent',
    minimumRegularSemesters: 8, maximumRegularSemesters: 8, minimumCreditHours: 124, maximumCreditHours: 144,
    generalEducationMinimumCredits: 30, generalEducationCompletionSemester: 4, capstoneCredits: 3, internshipCredits: 3,
    regularLoadMinimum: 15, regularLoadMaximum: 18, regularLoadExceptionMaximum: 21, minimumGraduationCgpa: 2.0,
    sourceNote: 'HEC Undergraduate Education Policy V1.1 (Fall 2023). Universities quote slightly different ranges (for example 120-144 or 124-148) and different maximum durations (6-7 years); confirm with your academic council. Maximum completion time and summer load are left unset because published values differ.',
  },
  {
    code: 'HEC-UEP-1.1-BS5', degreeTypeCode: 'BS5', name: 'HEC UEP V1.1 - Bachelor (5-Year professional)',
    description: 'Ten regular semesters and at least 160 credit hours; the professional council may prescribe more.',
    entryQualification: 'HSSC (12 years) or equivalent',
    minimumRegularSemesters: 10, maximumRegularSemesters: 10, minimumCreditHours: 160,
    regularLoadMinimum: 15, regularLoadMaximum: 18, regularLoadExceptionMaximum: 21, minimumGraduationCgpa: 2.0,
    sourceNote: 'HEC semester-system guidelines; the respective professional council (PEC, PMDC, PCP, ...) governs the final structure.',
  },
  {
    code: 'HEC-GRAD-MS', degreeTypeCode: 'MS', name: 'HEC graduate criteria - Master (MS/MA/MSc/MBA)',
    description: 'At least 30 credit hours: 24 credit hours of coursework plus 6 credit hours of thesis, or 30 credit hours of coursework. Three to four regular semesters, 9-12 credit hours per semester.',
    entryQualification: '16 years of education (4-year bachelor) or equivalent',
    minimumRegularSemesters: 3, maximumRegularSemesters: 4, maximumCompletionSemesters: 8, minimumCreditHours: 30,
    courseworkMinimumCredits: 24, thesisMinimumCredits: 6, regularLoadMinimum: 9, regularLoadMaximum: 12, minimumGraduationCgpa: 2.5,
    sourceNote: 'HEC MS/MPhil criteria and Graduate Education Policy 2023 as adopted by universities. The 2.50 minimum CGPA and the 4-year completion limit are commonly applied values; confirm against your postgraduate policy.',
  },
  {
    code: 'HEC-GRAD-MPHIL', degreeTypeCode: 'MPHIL', name: 'HEC graduate criteria - MPhil',
    description: 'At least 30 credit hours: 24 credit hours of coursework plus 6 credit hours of thesis, or 30 credit hours of coursework. Three to four regular semesters.',
    entryQualification: '16 years of education (4-year bachelor) or equivalent',
    minimumRegularSemesters: 3, maximumRegularSemesters: 4, maximumCompletionSemesters: 8, minimumCreditHours: 30,
    courseworkMinimumCredits: 24, thesisMinimumCredits: 6, regularLoadMinimum: 9, regularLoadMaximum: 12, minimumGraduationCgpa: 2.5,
    sourceNote: 'HEC MS/MPhil criteria and Graduate Education Policy 2023 as adopted by universities. Confirm CGPA and completion limit against your postgraduate policy.',
  },
  {
    code: 'HEC-GRAD-PHD', degreeTypeCode: 'PHD', name: 'HEC graduate criteria - PhD',
    description: 'At least 18 credit hours of graduate coursework, a comprehensive examination and at least 30 credit hours of dissertation research (48 in total). Minimum 3 and maximum 8 years.',
    entryQualification: '18 years of education (MS/MPhil) or equivalent',
    maximumCompletionSemesters: 16, minimumCreditHours: 48, courseworkMinimumCredits: 18, thesisMinimumCredits: 30, minimumGraduationCgpa: 3.0,
    sourceNote: 'HEC PhD policy as adopted by universities. A revised HEC doctoral policy raising coursework has been proposed; check the current notification before relying on the 18 credit hour figure.',
  },
];
