import { hash } from 'bcryptjs';
import { connectDatabase, disconnectDatabase } from '../dist/db/connection.js';
import * as M from '../dist/models/index.js';
import * as A from '../dist/models/admissionManagement.js';
import * as S from '../dist/models/academicStructure.js';

const actor = null;
const passwordHash = await hash('QaApplicant!2026', 10);

async function one(Model, where, defaults) {
  const [row, created] = await Model.findOrCreate({ where, defaults });
  return { row, created };
}

async function run() {
  await connectDatabase();
  const result = { academic: {}, admissions: {}, financial: {} };
  // Idempotent records commit independently so discovery does not hold locks.
  const tx = undefined;
  try {
    const faculties = [
      ['FAS', 'Faculty of Applied Sciences'],
      ['FET', 'Faculty of Engineering and Technology'],
      ['FBA', 'Faculty of Business Administration'],
    ];
    const facultyRows = {};
    for (const [code, name] of faculties) {
      const { row, created } = await one(M.AcademicUnit, { code }, { code, name, unitType: 'FACULTY', description: 'Synthetic QA faculty', isActive: true, createdBy: actor, updatedBy: actor });
      facultyRows[code] = row; result.academic.faculties = (result.academic.faculties ?? 0) + Number(created);
    }
    const departments = [
      ['CSE-QA', 'Computer Science (QA)', 'FAS'],
      ['SWE-QA', 'Software Engineering (QA)', 'FET'],
      ['ITE-QA', 'Information Technology (QA)', 'FET'],
      ['BBA-QA', 'Business Administration (QA)', 'FBA'],
    ];
    const departmentRows = {};
    for (const [code, name, faculty] of departments) {
      const { row, created } = await one(M.Department, { code }, { code, name, academicUnitId: facultyRows[faculty].id, isActive: true, createdBy: actor, updatedBy: actor });
      departmentRows[code] = row; result.academic.departments = (result.academic.departments ?? 0) + Number(created);
    }
    const degreeTypes = [
      ['ADP-QA', 'Associate Degree Programme', 'ASSOCIATE_DEGREE'],
      ['BS-QA', 'Bachelor Degree', 'BACHELOR'],
      ['MS-QA', 'Master Degree', 'MASTER'],
    ];
    const degreeTypeRows = {};
    for (const [code, name, awardLevel] of degreeTypes) {
      const { row, created } = await one(M.DegreeType, { code }, { code, name, awardLevel, isDegreeGranting: true, isActive: true, createdBy: actor, updatedBy: actor });
      degreeTypeRows[awardLevel] = row; result.academic.degreeTypes = (result.academic.degreeTypes ?? 0) + Number(created);
    }
    const degrees = [
      ['ADPQA', 'Associate Degree', degreeTypeRows.ASSOCIATE_DEGREE.id, '2 years'],
      ['BSQA', 'Bachelor of Science', degreeTypeRows.BACHELOR.id, '4 years'],
      ['MSQA', 'Master of Science', degreeTypeRows.MASTER.id, '2 years'],
    ];
    const degreeRows = {};
    for (const [abbreviation, name, degreeTypeId, typicalDuration] of degrees) {
      const { row, created } = await one(M.Degree, { abbreviation }, { abbreviation, name, degreeTypeId, typicalDuration, isActive: true });
      degreeRows[abbreviation] = row; result.academic.degrees = (result.academic.degrees ?? 0) + Number(created);
    }
    const programmes = [
      ['ADPCS-QA', 'Associate Degree in Computing (QA)', 'CSE-QA', 'ADPQA', 66, 4],
      ['BSCS-QA', 'BS Computer Science (QA)', 'CSE-QA', 'BSQA', 132, 8],
      ['BSSE-QA', 'BS Software Engineering (QA)', 'SWE-QA', 'BSQA', 132, 8],
      ['BSIT-QA', 'BS Information Technology (QA)', 'ITE-QA', 'BSQA', 132, 8],
      ['MSCS-QA', 'MS Computer Science (QA)', 'CSE-QA', 'MSQA', 30, 4],
    ];
    const programmeRows = {};
    for (const [code, name, department, degree, creditHours, totalSemesters] of programmes) {
      const { row, created } = await one(M.Program, { code }, { code, name, departmentId: departmentRows[department].id, degreeId: degreeRows[degree].id, duration: `${totalSemesters / 2} years`, creditHours, totalSemesters, minimumSemesters: totalSemesters, maximumSemesters: totalSemesters + 2, durationValue: totalSemesters / 2, durationUnit: 'YEARS', isCreditBearing: true, entryRequirement: 'Synthetic QA admission requirement', programmeStatus: 'ACTIVE', deliveryMode: 'ON_CAMPUS', intakeTerms: ['FALL', 'SPRING'], isActive: true });
      programmeRows[code] = row; result.academic.programmes = (result.academic.programmes ?? 0) + Number(created);
    }
    const years = {};
    for (const item of [['2026-27-QA', 'Academic Year 2026-2027', '2026-09-01', '2027-08-31', 'ACTIVE'], ['2027-28-QA', 'Academic Year 2027-2028', '2027-09-01', '2028-08-31', 'UPCOMING']]) {
      const [code, name, startDate, endDate, status] = item;
      const { row, created } = await one(M.AcademicYear, { code }, { code, name, startDate, endDate, status, isActive: true, description: 'Synthetic QA academic year', createdBy: actor, updatedBy: actor });
      years[code] = row; result.academic.academicYears = (result.academic.academicYears ?? 0) + Number(created);
    }
    const semesters = {};
    const semesterData = [
      ['FALL-26-QA', 'Fall 2026 QA', '2026-09-01', '2026-12-31', 'REGULAR', 'FALL', '2026-27-QA', 'ACTIVE'],
      ['SPRING-27-QA', 'Spring 2027 QA', '2027-01-15', '2027-05-31', 'REGULAR', 'SPRING', '2026-27-QA', 'UPCOMING'],
      ['SUMMER-27-QA', 'Summer 2027 QA', '2027-06-15', '2027-08-15', 'SUMMER', 'SUMMER', '2026-27-QA', 'UPCOMING'],
    ];
    for (const [code, name, startDate, endDate, termType, season, yearCode, status] of semesterData) {
      const { row, created } = await one(M.Semester, { code }, { academicYearId: years[yearCode].id, code, name, sequenceNumber: semesters[yearCode] ? 2 : 1, termType, season, startDate, endDate, registrationStart: startDate, registrationEnd: startDate, teachingStart: startDate, teachingEnd: endDate, status, isActive: true, createdBy: actor, updatedBy: actor });
      semesters[code] = row; result.academic.semesters = (result.academic.semesters ?? 0) + Number(created);
    }
    const ruleData = [
      ['HEC-ADP-QA-2026', degreeTypeRows.ASSOCIATE_DEGREE.id, 'ASSOCIATE_DEGREE', 4, 6, 60, 72, 2],
      ['HEC-BS-QA-2026', degreeTypeRows.BACHELOR.id, 'BACHELOR', 8, 10, 120, 150, 4],
      ['HEC-MS-QA-2026', degreeTypeRows.MASTER.id, 'MASTER', 4, 6, 30, 36, 2],
    ];
    for (const [code, degreeTypeId, name, minimumRegularSemesters, maximumRegularSemesters, minimumCreditHours, maximumCreditHours, minimumGraduationCgpa] of ruleData) {
      const { created } = await one(S.ProgrammeStructureRule, { code }, { degreeTypeId, code, name: `${name} synthetic structure rule`, effectiveFrom: '2026-01-01', status: 'PUBLISHED', enforcementMode: 'ADVISORY', entryQualification: 'Configured institutional admission policy', assessmentSystem: 'SEMESTER', isCreditBearing: true, minimumRegularSemesters, maximumRegularSemesters, maximumCompletionSemesters: maximumRegularSemesters + 2, minimumCreditHours, maximumCreditHours, generalEducationMinimumCredits: 18, majorMinimumCredits: 60, regularLoadMinimum: 12, regularLoadMaximum: 21, summerLoadMaximum: 9, summerRegularCoursesAllowed: false, minimumGraduationCgpa, sourceNote: 'Synthetic QA configuration; not an official HEC publication.', createdBy: actor, updatedBy: actor });
      result.academic.structureRules = (result.academic.structureRules ?? 0) + Number(created);
    }
    const categories = [['CORE-QA', 'Core Courses'], ['LAB-QA', 'Laboratory Courses'], ['GEN-QA', 'General Education'], ['ELECTIVE-QA', 'Electives']];
    const categoryRows = {};
    for (const [code, name] of categories) { const { row, created } = await one(M.CourseCategory, { code }, { code, name, description: 'Synthetic QA course category', isActive: true, createdBy: actor, updatedBy: actor }); categoryRows[code] = row; result.academic.courseCategories = (result.academic.courseCategories ?? 0) + Number(created); }
    const courseData = [
      ['CS-QA-101', 'Programming Fundamentals', 'CORE-QA', 'THEORY', 3, 3, 0, true], ['CS-QA-102', 'Programming Lab', 'LAB-QA', 'LAB', 1, 0, 1, true], ['CS-QA-201', 'Data Structures', 'CORE-QA', 'THEORY', 3, 3, 0, true], ['CS-QA-202', 'Data Structures Lab', 'LAB-QA', 'THEORY_LAB', 3, 2, 1, true], ['CS-QA-301', 'Database Systems', 'CORE-QA', 'THEORY_LAB', 4, 3, 1, true], ['CS-QA-401', 'Software Project', 'CORE-QA', 'PROJECT', 3, 0, 0, true], ['GEN-QA-001', 'University Orientation', 'GEN-QA', 'SEMINAR', 0, 0, 0, false], ['EL-QA-401', 'Applied Data Mining', 'ELECTIVE-QA', 'THEORY', 3, 3, 0, true],
    ];
    const courseRows = {};
    for (const [code, name, category, courseType, creditHours, theoryCreditHours, practicalCreditHours, isCreditBearing] of courseData) { const { row, created } = await one(M.Course, { code }, { categoryId: categoryRows[category].id, departmentId: departmentRows['CSE-QA'].id, code, name, description: 'Synthetic QA course', creditHours, theoryCreditHours, practicalCreditHours, contactHoursPerWeek: creditHours, courseType, courseNumberLevel: Number(code.match(/(\d{3})/)?.[1] ?? 100), gradingMode: isCreditBearing ? 'LETTER' : 'NON_GRADED', isCreditBearing, isSummerEligible: true, level: 'UNDERGRADUATE', status: 'ACTIVE', isActive: true, createdBy: actor, updatedBy: actor }); courseRows[code] = row; result.academic.courses = (result.academic.courses ?? 0) + Number(created); }
    for (const [course, prerequisiteCourse, minimumGrade] of [['CS-QA-201', 'CS-QA-101', 'C'], ['CS-QA-301', 'CS-QA-201', 'C']]) { const { created } = await one(M.CoursePrerequisite, { courseId: courseRows[course].id, prerequisiteCourseId: courseRows[prerequisiteCourse].id }, { courseId: courseRows[course].id, prerequisiteCourseId: courseRows[prerequisiteCourse].id, minimumGrade, isMandatory: true }); result.academic.prerequisites = (result.academic.prerequisites ?? 0) + Number(created); }
    { const { created } = await one(M.CourseCorequisite, { courseId: courseRows['CS-QA-202'].id, corequisiteCourseId: courseRows['CS-QA-201'].id }, { courseId: courseRows['CS-QA-202'].id, corequisiteCourseId: courseRows['CS-QA-201'].id, isMandatory: true, description: 'Synthetic QA co-requisite' }); result.academic.corequisites = Number(created); }
    { const { created } = await one(M.CourseEquivalency, { courseId: courseRows['CS-QA-301'].id, equivalentCourseId: courseRows['EL-QA-401'].id }, { courseId: courseRows['CS-QA-301'].id, equivalentCourseId: courseRows['EL-QA-401'].id, equivalencyType: 'REPLACEMENT', description: 'Synthetic QA replacement equivalency' }); result.academic.equivalencies = Number(created); }
    const curriculumVersions = {};
    for (const [programCode, versionName, versionNumber] of [['BSCS-QA', 'BSCS QA Curriculum v1', 1], ['BSSE-QA', 'BSSE QA Curriculum v1', 1], ['BSIT-QA', 'BSIT QA Curriculum v1', 1], ['MSCS-QA', 'MSCS QA Curriculum v1', 1]]) {
      const curriculum = (await one(M.Curriculum, { code: `${programCode}-CURR` }, { programId: programmeRows[programCode].id, code: `${programCode}-CURR`, name: `${versionName} definition`, description: 'Synthetic QA curriculum', isActive: true, createdBy: actor, updatedBy: actor })).row;
      const { row: version, created } = await one(M.CurriculumVersion, { curriculumId: curriculum.id, versionNumber }, { curriculumId: curriculum.id, versionNumber, name: versionName, description: 'Synthetic QA curriculum version', effectiveFrom: '2026-01-01', status: 'APPROVED', changeSummary: 'Synthetic QA baseline', createdBy: actor, updatedBy: actor });
      curriculumVersions[programCode] = version; result.academic.curriculumVersions = (result.academic.curriculumVersions ?? 0) + Number(created);
      for (const semesterNumber of [1, 2]) { const semester = (await one(M.CurriculumSemester, { curriculumVersionId: version.id, semesterNumber }, { curriculumVersionId: version.id, semesterNumber, name: `Semester ${semesterNumber}`, minimumCredits: 12, maximumCredits: 21, recommendedCredits: 15, typicalSeason: semesterNumber % 2 ? 'FALL' : 'SPRING', description: 'Synthetic QA semester' })).row; for (const courseCode of semesterNumber === 1 ? ['CS-QA-101', 'CS-QA-102', 'GEN-QA-001'] : ['CS-QA-201', 'CS-QA-202']) await one(M.CurriculumCourse, { curriculumSemesterId: semester.id, courseId: courseRows[courseCode].id }, { curriculumSemesterId: semester.id, courseId: courseRows[courseCode].id, classification: courseCode.startsWith('GEN') ? 'GENERAL_EDUCATION' : 'CORE', isMandatory: true, creditsOverride: null, displayOrder: 1, electiveGroupId: null }); }
    }
    for (const [programCode, version] of Object.entries(curriculumVersions)) { const { created } = await one(S.ProgrammeRequirement, { programId: programmeRows[programCode].id, curriculumVersionId: version.id, code: `${programCode}-TOTAL` }, { programId: programmeRows[programCode].id, curriculumVersionId: version.id, code: `${programCode}-TOTAL`, name: 'Total credit hours', category: 'TOTAL_CREDIT_HOURS', requirementType: 'MINIMUM_CREDITS', requiredValue: programmeRows[programCode].creditHours, unit: 'CREDIT_HOURS', isMandatory: true, displayOrder: 1, configuration: {}, effectiveFrom: '2026-01-01', isActive: true, status: 'PUBLISHED', createdBy: actor, updatedBy: actor }); result.academic.requirements = (result.academic.requirements ?? 0) + Number(created); }
    for (const [programCode, version] of Object.entries(curriculumVersions)) { const { created } = await one(S.ProgrammeCohort, { code: `${programCode}-F26-QA` }, { programId: programmeRows[programCode].id, curriculumVersionId: version.id, code: `${programCode}-F26-QA`, name: `${programmeRows[programCode].name} Fall 2026 Cohort`, admissionSessionId: null, entrySemesterId: semesters['FALL-26-QA'].id, entrySemesterNumber: 1, startDate: '2026-09-01', intakeCapacity: 60, status: 'ACTIVE', notes: 'Synthetic QA cohort', createdBy: actor, updatedBy: actor }); result.academic.cohorts = (result.academic.cohorts ?? 0) + Number(created); }
    for (const [courseCode, semesterCode, purpose] of [['CS-QA-101', 'FALL-26-QA', 'REGULAR'], ['CS-QA-201', 'SPRING-27-QA', 'REGULAR'], ['CS-QA-301', 'SUMMER-27-QA', 'REMEDIAL']]) { const { row: offering, created } = await one(S.CourseOffering, { courseId: courseRows[courseCode].id, semesterId: semesters[semesterCode].id, offeringPurpose: purpose }, { courseId: courseRows[courseCode].id, semesterId: semesters[semesterCode].id, offeringPurpose: purpose, offeringDepartmentId: departmentRows['CSE-QA'].id, status: 'OPEN', maximumSections: 3, summerExceptionReason: purpose === 'REMEDIAL' ? 'Synthetic remedial summer offering' : null, notes: 'Synthetic QA offering', createdBy: actor, updatedBy: actor }); await one(S.CourseOfferingSection, { offeringId: offering.id, sectionCode: 'A' }, { offeringId: offering.id, sectionCode: 'A', capacity: 40, status: 'OPEN' }); result.academic.courseOfferings = (result.academic.courseOfferings ?? 0) + Number(created); }
    const [admissionSession] = await M.AdmissionSession.findAll({ where: { name: 'Spring 2027 (Illustrative)' }, limit: 1 });
    const qaProgrammeSessions = {};
    for (const programCode of ['BSCS-QA', 'BSSE-QA', 'BSIT-QA', 'MSCS-QA', 'ADPCS-QA']) {
      const { row, created } = await one(M.ProgramAdmissionSession, { programId: programmeRows[programCode].id, admissionSessionId: admissionSession.id }, { programId: programmeRows[programCode].id, admissionSessionId: admissionSession.id, applicationFee: programCode === 'MSCS-QA' ? 7500 : 5000, availableSeats: 60, minimumPercentage: 50, eligibilityDescription: 'Synthetic QA eligibility configuration', requiredQualifications: programCode === 'MSCS-QA' ? ['PREVIOUS'] : ['MATRIC', 'INTERMEDIATE'], requiredDocuments: [{ documentType: 'PHOTOGRAPH', required: true }, { documentType: 'IDENTITY', required: true }], isAvailable: true, paymentTiming: 'AFTER_SUBMISSION', offerValidityDays: 7, waitlistEnabled: true, autoPromoteWaitlist: true, applicationFeeCurrency: 'PKR', strictAdmissionControls: true });
      qaProgrammeSessions[programCode] = row; result.admissions.programmeSessions = (result.admissions.programmeSessions ?? 0) + Number(created);
    }
    const programSession = qaProgrammeSessions['BSCS-QA'];
    if (admissionSession && programSession) { await admissionSession.update({ academicYearId: years['2026-27-QA'].id, intakeSemesterId: semesters['SPRING-27-QA'].id }); await programSession.update({ curriculumVersionId: curriculumVersions['BSCS-QA'].id }); }
    await one(S.ProgrammePathway, { fromProgramId: programmeRows['ADPCS-QA'].id, toProgramId: programmeRows['BSCS-QA'].id, pathwayType: 'LATERAL_ENTRY' }, { fromProgramId: programmeRows['ADPCS-QA'].id, toProgramId: programmeRows['BSCS-QA'].id, pathwayType: 'LATERAL_ENTRY', entrySemesterNumber: 5, minimumCreditHoursCompleted: 60, minimumCgpa: 2.5, maximumTransferCreditHours: 66, effectiveFrom: '2026-01-01', isActive: true, notes: 'Synthetic QA lateral-entry pathway', createdBy: actor, updatedBy: actor });
    const qaCohorts = await S.ProgrammeCohort.findAll({ where: { admissionSessionId: null } });
    for (const cohort of qaCohorts) await cohort.update({ admissionSessionId: admissionSession.id });
    const applicantStatuses = ['DRAFT', 'DRAFT', 'DRAFT', 'DRAFT', 'DRAFT'];
    for (let i = 0; i < 35; i += 1) {
      const n = String(i + 1).padStart(2, '0');
      const email = `qa.applicant.${n}@example.test`;
      const [role] = await M.Role.findOrCreate({ where: { name: 'STUDENT' }, defaults: { name: 'STUDENT' } });
      const { row: user } = await one(M.User, { email }, { name: `QA Applicant ${n}`, email, phone: `0300999${n}`, passwordHash, roleId: role.id, isActive: true, emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() });
      await one(M.AdmissionAccount, { email }, { userId: user.id, name: `QA Applicant ${n}`, email, phone: `0300999${n}`, passwordHash, accountStatus: 'ACTIVE' });
      const programSessionRow = i % 4 === 0 ? qaProgrammeSessions['BSIT-QA'] : i % 3 === 0 ? qaProgrammeSessions['BSSE-QA'] : i >= 25 ? qaProgrammeSessions['MSCS-QA'] : programSession;
      const { row: application, created } = await one(M.AdmissionApplication, { admissionAccountId: (await M.AdmissionAccount.findOne({ where: { email } })).id, admissionSessionId: admissionSession.id, programAdmissionSessionId: programSessionRow.id }, { admissionSessionId: admissionSession.id, programAdmissionSessionId: programSessionRow.id, applicationSource: i >= 30 ? 'MANUAL' : 'ONLINE', applicationStatus: applicantStatuses[i % applicantStatuses.length], paymentStatus: 'UNPAID', applicantProfile: { firstName: 'QA', lastName: `Applicant ${n}`, nationality: i >= 30 ? 'PK' : i >= 25 ? 'GB' : 'PK', email }, applicantGuardian: { guardianName: `Synthetic Guardian ${n}`, relationship: 'Parent', phone: `0311888${n}` }, applicantType: i >= 25 ? 'INTERNATIONAL' : 'DOMESTIC', admissionCategory: i >= 30 ? 'WALK_IN' : 'OPEN_MERIT', entryType: i >= 25 && i % 2 ? 'TRANSFER' : 'FRESH', entrySemesterNumber: 1, intakeChannel: i >= 30 ? 'WALK_IN' : 'ONLINE', paperFormNumber: i >= 30 ? `QA-PAPER-${n}` : null }); result.admissions.applications = (result.admissions.applications ?? 0) + Number(created); if (created) await M.AcademicRecord.create({ applicationId: application.id, qualificationLevel: i >= 25 ? 'BACHELOR' : 'INTERMEDIATE', institutionName: `Synthetic Institution ${n}`, board: 'Synthetic Board', passingYear: 2025, obtainedMarks: i % 4 === 0 ? null : 750, totalMarks: i % 4 === 0 ? null : 1100, percentage: i % 4 === 0 ? null : 68.18, resultStatus: i % 4 === 0 ? 'AWAITED' : 'DECLARED', expectedResultDate: i % 4 === 0 ? '2027-01-15' : null }, { transaction: tx }); }
    const feeHeads = [['QA-ADMISSION', 'Admission Processing Fee', 'ADMISSION'], ['QA-TUITION', 'Tuition Fee', 'TUITION'], ['QA-LAB', 'Laboratory Fee', 'LAB'], ['QA-SECURITY', 'Security Deposit', 'SECURITY']];
    const feeHeadRows = {};
    for (const [code, name, category] of feeHeads) { const { row, created } = await one(A.FeeHead, { code }, { code, name, category, refundClass: category === 'SECURITY' ? 'REFUNDABLE_ON_CLEARANCE' : 'SCHEDULE', isScholarshipEligible: category === 'TUITION', displayOrder: 10, isActive: true, createdBy: actor }); feeHeadRows[code] = row; result.financial.feeHeads = (result.financial.feeHeads ?? 0) + Number(created); }
    await one(A.ExchangeRate, { currency: 'USD', effectiveFrom: '2026-01-01' }, { currency: 'USD', rateToPkr: 280, effectiveFrom: '2026-01-01', source: 'Synthetic QA exchange rate', createdBy: actor });
    const { row: feeStructure, created: feeStructureCreated } = await one(A.FeeStructure, { code: 'QA-BSCS-SPRING-2027-DOM' }, { code: 'QA-BSCS-SPRING-2027-DOM', name: 'BSCS QA Spring 2027 Domestic Fees', programId: programmeRows['BSCS-QA'].id, admissionSessionId: admissionSession.id, academicYearId: years['2026-27-QA'].id, feeGroup: 'DOMESTIC', currency: 'PKR', effectiveFrom: '2027-01-01', effectiveUntil: '2027-12-31', status: 'DRAFT', firstSemesterCreditHours: 15, enrollmentPaymentRule: 'FIRST_CHALLAN', lateFeePerDay: 100, lateFeeCap: 3000, graceDays: 7, notes: 'Synthetic QA fee structure', createdBy: actor, updatedBy: actor });
    result.financial.feeStructures = Number(feeStructureCreated);
    for (const [feeHead, amount, basis] of [['QA-ADMISSION', 5000, 'FIXED'], ['QA-TUITION', 75000, 'FIXED'], ['QA-LAB', 10000, 'FIXED'], ['QA-SECURITY', 15000, 'FIXED']]) await one(A.FeeStructureItem, { feeStructureId: feeStructure.id, feeHeadId: feeHeadRows[feeHead].id }, { feeStructureId: feeStructure.id, feeHeadId: feeHeadRows[feeHead].id, basis, amount, appliesTo: 'FIRST_SEMESTER', isOptional: false, displayOrder: 10 });
    await one(A.InstallmentPlan, { code: 'QA-3-INSTALLMENTS' }, { code: 'QA-3-INSTALLMENTS', name: 'QA Three Installments', installments: 3, schedule: [{ percent: 40, dueOffsetDays: 0 }, { percent: 30, dueOffsetDays: 45 }, { percent: 30, dueOffsetDays: 90 }], anchor: 'CLASSES_START', appliesToCategories: ['DOMESTIC'], surchargePercent: 0, isActive: true });
    const { row: scheme, created: schemeCreated } = await one(A.ScholarshipScheme, { code: 'QA-MERIT-2027' }, { code: 'QA-MERIT-2027', name: 'QA Merit Scholarship', description: 'Synthetic QA scholarship configuration', category: 'MERIT', fundingSource: 'UNIVERSITY', benefitType: 'PERCENT', benefitValue: 25, currency: 'PKR', applicantTypes: ['DOMESTIC'], degreeAwardLevels: ['BACHELOR'], requiresApplication: true, autoAward: false, durationType: 'ACADEMIC_YEAR_RENEWABLE', durationSemesters: 2, isStackable: false, maxCombinedPercent: 50, seatScope: 'PER_PROGRAMME_SESSION', applicationStart: '2026-10-01', applicationEnd: '2027-03-31', approvalTiers: [{ maxPercent: 25, role: 'ADMIN' }, { maxPercent: 50, role: 'SUPER_ADMIN' }], status: 'ACTIVE', effectiveFrom: '2026-10-01', createdBy: actor, updatedBy: actor });
    result.financial.scholarshipSchemes = Number(schemeCreated);
    await one(A.ScholarshipMeritBand, { schemeId: scheme.id, qualificationLevel: 'INTERMEDIATE' }, { schemeId: scheme.id, qualificationLevel: 'INTERMEDIATE', minPercentage: 80, maxPercentage: 100, awardPercent: 25 });
    await one(A.RefundPolicy, { code: 'QA-REFUND-2027' }, { code: 'QA-REFUND-2027', name: 'QA Refund Policy', appliesToAwardLevels: ['BACHELOR', 'MASTER'], effectiveFrom: '2026-01-01', tuitionSchedule: [{ untilDay: 0, percent: 0 }, { untilDay: 10, percent: 50 }, { untilDay: 9999, percent: 100 }], nonRefundableCategories: ['ADMISSION'], failedConditionTuitionPercent: 50, universityErrorRefundAll: true, visaRefusalTuitionPercent: 50, deferralRetainedCategories: ['TUITION'], claimWindowDays: 365, status: 'DRAFT', createdBy: actor });
    if (tx) await tx.commit();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (tx) await tx.rollback();
    throw error;
  } finally { await disconnectDatabase(); }
}

await run();
