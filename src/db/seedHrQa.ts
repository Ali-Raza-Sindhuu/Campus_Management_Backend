import { config } from '../config/env.js';
import { sequelize } from './connection.js';
import '../models/index.js';
import { AcademicUnit, Department } from '../models/index.js';
import { HrDesignation, HrGrade, HrPosition } from '../models/hr/foundation.js';
import { HrCandidate, HrCandidateStageHistory, HrOnboardingTemplate, HrRequisition, HrVacancy, HrVacancyPublicationHistory } from '../models/hr/recruitment.js';
import { HrQaRequirement } from '../models/hr/qa.js';
import { HrEligibilityRule } from '../models/hr/qualifications.js';
import { prepareDemoSeed, finishDemoSeed } from './seedSafety.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';

const REQUIREMENTS = [
  ['recruitment-requisitions', 'REQ-LIFECYCLE', 'Complete requisition lifecycle', 'Create, submit, correct, approve, reject, open, fill, close and cancel requisitions.'],
  ['recruitment-requisitions', 'REQ-APPROVAL-HISTORY', 'Approval history and configurable chain', 'Record stage decisions, approver, timestamp and remarks without duplicate approvals.'],
  ['recruitment-requisitions', 'REQ-APPROVAL-INBOX', 'Role-assigned approval inbox and notifications', 'Route each configured approval stage to one active authorized user, isolate inbox results, and persist user-owned in-app notifications.'],
  ['recruitment-requisitions', 'REQ-HEADCOUNT', 'Strict and advisory headcount validation', 'Validate position headcount and concurrent requisition volume transactionally.'],
  ['recruitment-requisitions', 'REQ-PERMISSIONS', 'Role and department scope security', 'Enforce permissions, department scope, requester separation and approval authority.'],
  ['recruitment-requisitions', 'REQ-FRONTEND', 'Frontend requisition functionality', 'Provide listing, form, detail, timeline and workflow actions using live APIs.'],
] as const;

async function seed() {
  if (config.nodeEnv !== 'development' || !isLocalDevelopmentDatabase()) {
    throw new Error('Fictional HRMS demo data can only be seeded into a local development database.');
  }
  await sequelize.authenticate();

  await sequelize.transaction(async (transaction) => {
    const [unit] = await AcademicUnit.findOrCreate({
      where: { code: 'QA-FAC' },
      defaults: { code: 'QA-FAC', name: 'Fictional Faculty of Computing', unitType: 'FACULTY', isActive: true },
      transaction,
    });
    if (unit.name !== 'Fictional Faculty of Computing') throw new Error('QA-FAC exists but is not the reserved fictional faculty record.');
    const [department] = await Department.findOrCreate({
      where: { code: 'QA-CS' },
      defaults: { code: 'QA-CS', name: 'Fictional Computer Science Department', academicUnitId: unit.id, isActive: true },
      transaction,
    });
    if (department.name !== 'Fictional Computer Science Department' || Number(department.academicUnitId) !== Number(unit.id)) {
      throw new Error('QA-CS exists but is not the reserved fictional department record.');
    }
    const [grade] = await HrGrade.findOrCreate({
      where: { code: 'QA-BPS18' },
      defaults: { code: 'QA-BPS18', name: 'Fictional Grade 18', category: 'FACULTY', levelOrder: 18, isActive: true },
      transaction,
    });
    if (grade.name !== 'Fictional Grade 18') throw new Error('QA-BPS18 exists but is not the reserved fictional grade record.');
    const [designation] = await HrDesignation.findOrCreate({
      where: { code: 'QA-AP' },
      defaults: { code: 'QA-AP', title: 'Fictional Assistant Professor', category: 'FACULTY', academicRank: 'ASSISTANT_PROFESSOR', defaultGradeId: grade.id, isTeaching: true, isActive: true },
      transaction,
    });
    if (designation.title !== 'Fictional Assistant Professor') throw new Error('QA-AP exists but is not the reserved fictional designation record.');
    const [position] = await HrPosition.findOrCreate({
      where: { code: 'QA-CS-AP-01' },
      defaults: {
        code: 'QA-CS-AP-01',
        designationId: designation.id,
        departmentId: department.id,
        academicUnitId: unit.id,
        gradeId: grade.id,
        sanctionedHeadcount: 3,
        status: 'APPROVED',
        effectiveFrom: '2026-01-01',
      },
      transaction,
    });
    if (Number(position.departmentId) !== Number(department.id)
      || Number(position.designationId) !== Number(designation.id)
      || Number(position.gradeId) !== Number(grade.id)) {
      throw new Error('QA-CS-AP-01 exists but does not reference the reserved fictional HR records.');
    }
    await HrEligibilityRule.findOrCreate({
      where: { code: 'QA-ASSISTANT-PROFESSOR' },
      defaults: {
        code: 'QA-ASSISTANT-PROFESSOR',
        academicRank: 'ASSISTANT_PROFESSOR',
        disciplineGroup: 'GENERAL',
        minDegreeLevel: 'PHD',
        maxThirdDivisions: 0,
        requireFirstClass: true,
        minExperienceYears: 2,
        minPublicationsTotal: 0,
        minPublicationsRecent: 0,
        recentWindowYears: 5,
        foreignEquivalenceRequired: false,
        effectiveFrom: '2026-01-01',
        status: 'PUBLISHED',
        enforcementMode: 'STRICT',
        sourceNote: 'Fictional rule for the HRMS development demonstration.',
      },
      transaction,
    });
    await HrOnboardingTemplate.findOrCreate({
      where: { code: 'QA-ONBOARDING' },
      defaults: {
        code: 'QA-ONBOARDING',
        name: 'Fictional HR QA onboarding',
        items: [
          { task: 'Verify fictional identity and credentials', ownerRole: 'HR_OFFICER', dueDays: -10 },
          { task: 'Prepare fictional employee record', ownerRole: 'HR_OFFICER', dueDays: -5 },
          { task: 'Complete fictional university orientation', ownerRole: 'DEPARTMENT_COORDINATOR', dueDays: 3 },
        ],
      },
      transaction,
    });

    for (const [moduleCode, requirementKey, title, requirementText] of REQUIREMENTS) {
      await HrQaRequirement.findOrCreate({
        where: { moduleCode, requirementKey },
        defaults: { moduleCode, requirementKey, title, requirementText, verificationStatus: 'PENDING' },
        transaction,
      });
    }

    const requisitions = [
      ['QA-REQ-2026-001', 'DRAFT'],
      ['QA-REQ-2026-002', 'SUBMITTED'],
      ['QA-REQ-2026-003', 'APPROVED'],
      ['QA-REQ-2026-004', 'OPEN'],
    ] as const;
    for (const [number, status] of requisitions) {
      const [requisition] = await HrRequisition.findOrCreate({
        where: { requisitionNumber: number },
        defaults: {
          requisitionNumber: number,
          designationId: designation.id,
          positionId: position.id,
          departmentId: department.id,
          academicUnitId: unit.id,
          gradeId: grade.id,
          academicRank: 'ASSISTANT_PROFESSOR',
          requestedPositions: 1,
          employmentType: 'TENURE_TRACK',
          justification: 'Fictional HRMS staffing requirement for development demonstration.',
          requiredQualification: 'Fictional PhD or equivalent',
          requiredExperience: 'Fictional two years of academic experience',
          requiredSkills: 'Fictional teaching and research skills',
          status,
        },
        transaction,
      });
      if (requisition.justification !== 'Fictional HRMS staffing requirement for development demonstration.') {
        throw new Error(`${number} exists but is not a reserved fictional HRMS demo requisition.`);
      }
      if (status === 'OPEN') {
        const closingDate = new Date();
        closingDate.setFullYear(closingDate.getFullYear() + 1);
        const date = closingDate.toISOString().slice(0, 10);
        const openingDate = new Date();
        const opening = openingDate.toISOString().slice(0, 10);
        await requisition.update({ applicationClosingDate: date, closesOn: date }, { transaction });
        const [vacancy, vacancyCreated] = await HrVacancy.findOrCreate({
          where: { requisitionId: Number(requisition.id) },
          defaults: {
            requisitionId: Number(requisition.id),
            slug: `qa-${number.toLowerCase()}`,
            publicTitle: 'Fictional Assistant Professor',
            description: 'Fictional public Careers vacancy for development lifecycle verification.',
            responsibilities: 'Teach fictional computing courses\nSupport fictional research activity',
            qualifications: 'Fictional PhD or equivalent',
            experience: 'Fictional two years academic experience',
            skills: 'Teaching\nResearch',
            employmentType: 'TENURE_TRACK',
            gradeLabel: 'Fictional Grade 18',
            departmentLabel: 'Fictional Computer Science Department',
            facultyLabel: 'Fictional Faculty of Computing',
            applicationInstructions: 'Submit the fictional application with accurate supporting documents.',
            requiredDocuments: 'CV\nQualifications',
            openingDate: opening,
            closingDate: date,
            status: 'PUBLISHED',
          },
          transaction,
        });
        if (vacancyCreated) {
          await HrVacancyPublicationHistory.create({
            vacancyId: Number(vacancy.id),
            fromStatus: null,
            toStatus: 'PUBLISHED',
            actorId: null,
            remarks: 'Fictional HR QA vacancy seeded for public application verification.',
            metadata: null,
          }, { transaction });
        }
        const demoCandidates = [
          ['Samira', 'Khan', 'qa-candidate-one@example.invalid', 'QA-APP-2026-001', 'VERIFIED', 'PHD'],
          ['Omar', 'Iqbal', 'qa-candidate-two@example.invalid', 'QA-APP-2026-002', 'PENDING', 'MASTER'],
        ] as const;
        for (const [firstName, lastName, email, applicationNumber, verificationStatus, level] of demoCandidates) {
          const [candidate, wasCreated] = await HrCandidate.findOrCreate({
            where: { requisitionId: Number(requisition.id), email },
            defaults: {
              requisitionId: Number(requisition.id),
              applicationNumber,
              firstName,
              lastName,
              email,
              phone: '+92-300-555-0101',
              nationality: 'PK',
              source: 'FICTIONAL_HR_QA',
              status: 'APPLIED',
              profile: {
                qualifications: [{
                  level,
                  degreeTitle: `Fictional ${level} of Computing`,
                  fieldOfStudy: 'Fictional Computer Science',
                  institution: 'Fictional National University',
                  endYear: 2022,
                  division: 'FIRST',
                  verificationStatus,
                  equivalenceRequired: false,
                }],
                experiences: verificationStatus === 'VERIFIED' ? [{
                  employer: 'Fictional Institute of Technology',
                  roleTitle: 'Fictional Lecturer',
                  experienceType: 'TEACHING',
                  startDate: '2021-01-01',
                  endDate: '2024-01-01',
                  verified: true,
                }] : [],
                publications: [],
              },
            },
            transaction,
          });
          if (wasCreated) {
            await HrCandidateStageHistory.create({
              candidateId: candidate.id,
              fromStatus: null,
              toStatus: 'APPLIED',
              actorId: null,
              reason: 'Fictional HR QA candidate seed',
            }, { transaction });
          }
        }
      }
    }
  });
}

try {
  await prepareDemoSeed();
  await seed();
  console.log(JSON.stringify({ success: true, message: 'Fictional HRMS demo data is available in the local CMS development database.' }));
} finally {
  await finishDemoSeed();
}
