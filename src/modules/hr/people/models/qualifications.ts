import { A, define } from './define.js';

export const HrQualification = define('HrQualification', 'hr_qualifications', {
  id: A.id,
  employeeId: A.uint(false),
  level: A.en(['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC', 'CERTIFICATE']),
  degreeTitle: A.str(150, false),
  fieldOfStudy: A.str(150, false),
  disciplineGroup: A.en(['GENERAL', 'ENGINEERING_IT_COMPUTING', 'LAW', 'ARTS_DESIGN', 'ALLIED_HEALTH', 'ARCHITECTURE']),
  institution: A.str(180, false),
  country: A.str(2, false, 'PK'),
  yearsOfEducation: A.uint(),
  startYear: A.uint(),
  endYear: A.uint(false),
  division: A.en(['FIRST', 'SECOND', 'THIRD', 'NOT_APPLICABLE']),
  cgpa: A.dec('cgpa', 4, 2),
  cgpaScale: A.dec('cgpaScale', 4, 2),
  hecRecognized: A.bool(true),
  relevantToDiscipline: A.bool(true),
  equivalenceRequired: A.bool(false),
  equivalenceCertificateNumber: A.str(80),
  equivalenceDate: A.date(),
  verificationStatus: A.en(['PENDING', 'VERIFIED', 'REJECTED'], false, 'PENDING'),
  verifiedBy: A.uint(),
  verifiedAt: A.date(),
  documentId: A.uint(),
});

export const HrExperience = define('HrExperience', 'hr_experiences', {
  id: A.id,
  employeeId: A.uint(false),
  employer: A.str(180, false),
  roleTitle: A.str(150, false),
  experienceType: A.en(['TEACHING', 'RESEARCH', 'INDUSTRY', 'ADMINISTRATIVE']),
  startDate: A.date(false),
  endDate: A.date(),
  verified: A.bool(false),
  verifiedBy: A.uint(),
  verifiedAt: A.date(),
});

export const HrPublication = define('HrPublication', 'hr_publications', {
  id: A.id,
  employeeId: A.uint(false),
  title: A.str(255, false),
  venue: A.str(200, false),
  publicationYear: A.uint(false),
  publicationType: A.en(['JOURNAL', 'CONFERENCE', 'BOOK', 'CHAPTER', 'PATENT', 'OTHER']),
  indexing: A.str(100),
  hecRecognized: A.bool(true),
  authorshipPosition: A.en(['FIRST', 'CORRESPONDING', 'CO_AUTHOR', 'OTHER']),
  doi: A.str(150),
  countsTowardsCriteria: A.bool(true),
  verified: A.bool(false),
});

export const HrProfessionalRegistration = define('HrProfessionalRegistration', 'hr_professional_registrations', {
  id: A.id,
  employeeId: A.uint(false),
  body: A.str(100, false),
  number: A.str(80, false),
  issueDate: A.date(),
  expiryDate: A.date(),
  status: A.en(['ACTIVE', 'EXPIRED', 'PENDING'], false, 'ACTIVE'),
});

export const HrResearchProfile = define('HrResearchProfile', 'hr_research_profiles', {
  id: A.id,
  employeeId: A.uint(false),
  orcid: A.str(30),
  scholarUrl: A.str(255),
  scopusId: A.str(50),
});

export const HrEligibilityRule = define('HrEligibilityRule', 'hr_eligibility_rules', {
  id: A.id,
  code: A.str(60, false),
  academicRank: A.en(['LECTURER', 'ASSISTANT_PROFESSOR', 'ASSOCIATE_PROFESSOR', 'PROFESSOR', 'INSTRUCTOR', 'LAB_ENGINEER', 'RESEARCH_ASSOCIATE', 'TEACHING_ASSISTANT', 'VISITING_FACULTY', 'ADJUNCT_FACULTY']),
  disciplineGroup: A.en(['GENERAL', 'ENGINEERING_IT_COMPUTING', 'LAW', 'ARTS_DESIGN', 'ALLIED_HEALTH', 'ARCHITECTURE'], false, 'GENERAL'),
  employmentType: A.str(40),
  minDegreeLevel: A.en(['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC', 'CERTIFICATE']),
  minYearsOfEducation: A.uint(),
  maxThirdDivisions: A.uint(false, 0),
  requireFirstClass: A.bool(true),
  minExperienceYears: A.dec('minExperienceYears', 4, 1),
  minPublicationsTotal: A.uint(),
  minPublicationsRecent: A.uint(),
  recentWindowYears: A.uint(false, 5),
  foreignEquivalenceRequired: A.bool(true),
  professionalRegistrationBody: A.str(80),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'PUBLISHED'),
  enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  sourceNote: A.text(),
});

export const HrSupervisionRule = define('HrSupervisionRule', 'hr_supervision_rules', {
  id: A.id,
  code: A.str(60, false),
  supervisionLevel: A.en(['MS_MPHIL', 'PHD']),
  minDegreeLevel: A.en(['MATRIC', 'INTERMEDIATE', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MPHIL', 'PHD', 'POST_DOC', 'CERTIFICATE']),
  minPostQualificationExperienceYears: A.dec('minPostQualificationExperienceYears', 4, 1),
  minPublications: A.uint(),
  maxStudents: A.uint(),
  effectiveFrom: A.date(false),
  effectiveUntil: A.date(),
  status: A.en(['DRAFT', 'PUBLISHED', 'ARCHIVED'], false, 'DRAFT'),
  enforcementMode: A.en(['ADVISORY', 'STRICT'], false, 'ADVISORY'),
  sourceNote: A.text(),
});

export const HrEligibilityOverride = define('HrEligibilityOverride', 'hr_eligibility_overrides', {
  id: A.id,
  employeeId: A.uint(),
  candidateId: A.uint(),
  ruleId: A.uint(false),
  targetRank: A.str(60, false),
  reason: A.text(false),
  approvedBy: A.uint(),
});
