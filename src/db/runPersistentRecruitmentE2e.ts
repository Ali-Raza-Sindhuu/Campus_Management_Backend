import request from 'supertest';
import app from '../app.js';
import { sequelize } from './connection.js';
import { HrRequisition, HrCandidate, HrOffer, HrVacancy, HrInterviewRound } from '../models/hr/recruitment.js';
import { HrEmployee } from '../models/hr/employee.js';
import { HrPosition, HrDesignation, HrGrade } from '../models/hr/foundation.js';
import { AcademicUnit, Department, User } from '../models/index.js';
import { resetAccountPassword } from '../services/hr/accountService.js';
import { seedTemporaryHrmsIdentities } from '../services/hr/temporaryIdentitySeed.js';

const justification = 'PERSISTENT fictional Assistant Professor recruitment verification for POS-001; demo lifecycle record.';

async function authenticateApprover(email: string, employeeNumber: string): Promise<{
  agent: ReturnType<typeof request.agent>;
  employee: InstanceType<typeof HrEmployee>;
  password: string;
}> {
  const employee = await HrEmployee.findOne({ where: { employeeNumber } });
  if (!employee) throw new Error(`Missing temporary approver ${employeeNumber}.`);
  const reset = await resetAccountPassword(Number(employee.id), null);
  const agent = request.agent(app);
  await agent.post('/api/v1/staff/login')
    .send({ email, password: reset.temporaryPassword })
    .expect(200);
  await agent.post('/api/v1/staff/change-password')
    .send({
      currentPassword: reset.temporaryPassword,
      newPassword: `Persistent-${employeeNumber}-${Date.now()}!`,
    })
    .expect(200);
  return { agent, employee, password: reset.temporaryPassword };
}

async function main(): Promise<void> {
  await sequelize.authenticate();
  await seedTemporaryHrmsIdentities();

  const department = await Department.findOne({ where: { code: 'CSE', isActive: true } });
  const faculty = await AcademicUnit.findOne({ where: { code: 'FIT', isActive: true } });
  const designation = await HrDesignation.findOne({ where: { code: 'AC-FAC-01', isActive: true } });
  const grade = await HrGrade.findOne({ where: { code: 'BPS-19', isActive: true } });
  const position = await HrPosition.findOne({ where: { code: 'POS-001', status: 'APPROVED' } });
  if (!department || !faculty || !designation || !grade || !position) {
    throw new Error('The persistent CSE/POS-001 staffing fixture is incomplete.');
  }

  const admin = await User.findOne({ include: ['role'] });
  void admin;
  const adminAgent = request.agent(app);
  await adminAgent.post('/api/v1/admin/login')
    .send({ email: 'admin@gmail.com', password: 'demo123@R' })
    .expect(200);

  const hod = await authenticateApprover('emp-hr-1201@demo.invalid', 'EMP-HR-1201');
  const dean = await authenticateApprover('emp-hr-1202@demo.invalid', 'EMP-HR-1202');
  const hr = await authenticateApprover('emp-hr-1204@demo.invalid', 'EMP-HR-1204');

  let requisition = await HrRequisition.findOne({
    where: {
      justification,
    },
  });
  if (!requisition) {
    const closingDate = new Date();
    closingDate.setMonth(closingDate.getMonth() + 2);
    const created = await adminAgent.post('/api/v1/admin/hr/recruitment/requisitions')
      .send({
        designationId: Number(designation.id),
        gradeId: Number(grade.id),
        positionId: Number(position.id),
        departmentId: Number(department.id),
        academicUnitId: Number(faculty.id),
        requestedPositions: 2,
        employmentType: 'PERMANENT',
        academicRank: 'ASSISTANT_PROFESSOR',
        requiredRank: 'ASSISTANT_PROFESSOR',
        requiredQualification: 'PhD in Computer Science or a closely related field.',
        requiredExperience: 'At least two years of relevant academic or research experience.',
        requiredSkills: 'Teaching, research, curriculum development, and academic supervision.',
        vacancyRequirements: 'Permanent Assistant Professor vacancy for Computer Science.',
        jobResponsibilities: 'Deliver lectures, supervise academic activities, conduct research, and participate in departmental service.',
        justification,
        disciplineGroup: 'GENERAL',
        preferredJoiningDate: '2027-01-15',
        applicationClosingDate: closingDate.toISOString().slice(0, 10),
        closesOn: closingDate.toISOString().slice(0, 10),
        remarks: 'Persistent fictional recruitment verification record.',
      })
      .expect(201);
    requisition = await HrRequisition.findByPk(Number(created.body.data.id));
  }
  if (!requisition) throw new Error('Persistent requisition creation failed.');
  const requisitionId = Number(requisition.id);
  if (String(requisition.status) === 'DRAFT') {
    await adminAgent.post(`/api/v1/admin/hr/recruitment/requisitions/${requisitionId}/submit`).send({}).expect(200);
  }
  if (String(requisition?.status) === 'SUBMITTED') {
    const hodMe = await hod.agent.get('/api/v1/staff/me').expect(200);
    const hodInbox = await hod.agent.get('/api/v1/admin/hr/recruitment/approval-inbox?tab=PENDING').expect(200);
    const hodItem = await hod.agent.get(`/api/v1/admin/hr/recruitment/approval-inbox/${requisition.id}`);
    if (!hodInbox.body.data.items.some((item: { id: number }) => Number(item.id) === requisitionId) || hodItem.status !== 200) {
      throw new Error(`HOD inbox verification failed: me=${JSON.stringify(hodMe.body.data)} inbox=${JSON.stringify(hodInbox.body)} itemStatus=${hodItem.status}`);
    }
    const hodApproval = await hod.agent.post(`/api/v1/admin/hr/recruitment/requisitions/${requisitionId}/approve`).send({ remarks: 'Fictional HOD approval.' });
    if (hodApproval.status !== 200) {
      throw new Error(`HOD approval failed: ${hodApproval.status} ${JSON.stringify(hodApproval.body)}`);
    }
  }
  requisition = await HrRequisition.findByPk(Number(requisition.id));
  if (requisition?.status === 'SUBMITTED') {
    await dean.agent.post(`/api/v1/admin/hr/recruitment/requisitions/${requisition.id}/approve`).send({ remarks: 'Fictional Dean approval.' }).expect(200);
  }
  requisition = await HrRequisition.findByPk(Number(requisition?.id));
  if (requisition?.status === 'SUBMITTED') {
    await hr.agent.post(`/api/v1/admin/hr/recruitment/requisitions/${requisition.id}/approve`).send({ remarks: 'Fictional HR Manager approval.' }).expect(200);
  }
  requisition = await HrRequisition.findByPk(Number(requisition?.id));
  if (!requisition || !['APPROVED', 'OPEN'].includes(String(requisition.status))) {
    throw new Error(`Requisition did not reach APPROVED or OPEN: ${requisition?.status}`);
  }

  if (requisition.applicationClosingDate && requisition.applicationClosingDate < new Date().toISOString().slice(0, 10)) {
    throw new Error('The persistent requisition closing date is in the past.');
  }
  if (String(requisition.status) === 'APPROVED') {
    await adminAgent.post(`/api/v1/admin/hr/recruitment/requisitions/${requisition.id}/open`).send({}).expect(200);
  }

  let vacancy = await HrVacancy.findOne({ where: { requisitionId: Number(requisition.id) } });
  if (!vacancy) {
    const draft = await adminAgent.post(`/api/v1/admin/hr/recruitment/vacancies/from-requisition/${requisition.id}`)
      .send({
        publicTitle: 'Assistant Professor - Computer Science',
        description: 'Permanent fictional academic position for the Computer Science department.',
        responsibilities: 'Deliver lectures\nConduct research\nSupervise academic activities',
        qualifications: 'PhD in Computer Science or closely related discipline',
        experience: 'At least two years of academic or research experience',
        skills: 'Teaching\nResearch\nCurriculum development',
        salaryInformation: 'As per university scale',
        applicationInstructions: 'Submit the application and supporting documents through the Careers page.',
        requiredDocuments: 'CV\nDegree certificates\nExperience letter',
        openingDate: new Date().toISOString().slice(0, 10),
        closingDate: String(requisition.applicationClosingDate),
        gradeLabel: 'BPS-19',
      })
      .expect(201);
    vacancy = await HrVacancy.findByPk(Number(draft.body.data.id));
  }
  if (!vacancy) throw new Error('Vacancy draft creation failed.');
  if (vacancy.status !== 'PUBLISHED') {
    await adminAgent.post(`/api/v1/admin/hr/recruitment/vacancies/${vacancy.id}/publish`).send({ remarks: 'Persistent fictional vacancy publication.' }).expect(200);
  }

  const publicVacancies = await request(app)
    .get('/api/v1/public/hr/recruitment/vacancies')
    .expect(200);
  if (!publicVacancies.body.data.some((item: { slug: string }) => item.slug === vacancy?.slug)) {
    throw new Error('Published vacancy is not visible on public Careers.');
  }

  let candidate = await HrCandidate.findOne({
    where: { requisitionId: Number(requisition.id), email: 'persistent-recruitment-candidate@example.invalid' },
  });
  if (!candidate) {
    const pdf = Buffer.from('%PDF-1.7\nPersistent fictional recruitment candidate document', 'ascii');
    const applied = await request(app)
      .post(`/api/v1/public/hr/recruitment/vacancies/${vacancy.slug}/applications`)
      .field('firstName', 'Persistent')
      .field('lastName', 'Applicant')
      .field('email', 'persistent-recruitment-candidate@example.invalid')
      .field('phone', '+92-300-555-0199')
      .field('privacyConsent', 'true')
      .field('profile', JSON.stringify({
        qualifications: [{
          level: 'PHD',
          degreeTitle: 'PhD Computer Science',
          fieldOfStudy: 'Computer Science',
          institution: 'Fictional University',
          endYear: 2024,
          division: 'FIRST',
          verificationStatus: 'VERIFIED',
          equivalenceStatus: 'VERIFIED',
        }],
        experiences: [{
          employer: 'Fictional Institute',
          roleTitle: 'Lecturer',
          experienceType: 'TEACHING',
          startDate: '2021-01-01',
          endDate: '2026-01-01',
          verified: true,
        }],
        publications: [],
      }))
      .field('documentTypes', JSON.stringify(['CV']))
      .attach('documents', pdf, { filename: 'persistent-cv.pdf', contentType: 'application/pdf' })
      .expect(201);
    void applied;
    candidate = await HrCandidate.findOne({
      where: { requisitionId: Number(requisition.id), email: 'persistent-recruitment-candidate@example.invalid' },
    });
  }
  if (!candidate) throw new Error('Persistent candidate application creation failed.');

  if (String(candidate.status) === 'APPLIED') {
    const profile = candidate.profile as {
      qualifications?: Array<Record<string, unknown>>;
      experiences?: Array<Record<string, unknown>>;
      publications?: Array<Record<string, unknown>>;
    } | null;
    await candidate.update({
      profile: {
        ...(profile ?? {}),
        qualifications: (profile?.qualifications ?? []).map((qualification) => ({
          ...qualification,
          verificationStatus: 'VERIFIED',
          equivalenceStatus: 'VERIFIED',
        })),
        experiences: (profile?.experiences ?? []).map((experience) => ({ ...experience, verified: true })),
      },
    });
  }

  let eligibility: Record<string, unknown> | undefined;
  if (String(candidate.status) === 'APPLIED') {
    const response = await adminAgent
      .post(`/api/v1/admin/hr/recruitment/candidates/${candidate.id}/eligibility-screen`)
      .send({})
      .expect(200);
    eligibility = response.body.data as Record<string, unknown>;
  }
  candidate = await HrCandidate.findByPk(Number(candidate.id));
  if (!candidate || !['ELIGIBLE', 'SCREENED_OUT', 'SHORTLISTED', 'INTERVIEWING', 'SELECTED', 'OFFERED', 'OFFER_ACCEPTED', 'ONBOARDING', 'HIRED'].includes(String(candidate.status))) {
    throw new Error(`Unexpected candidate status after eligibility: ${candidate?.status}`);
  }
  void eligibility;

  candidate = await HrCandidate.findByPk(Number(candidate?.id));
  if (candidate?.status === 'ELIGIBLE') {
    await adminAgent.patch(`/api/v1/admin/hr/recruitment/candidates/${candidate.id}/status`)
      .send({ status: 'SHORTLISTED', reason: 'Persistent fictional shortlist.' })
      .expect(200);
  }

  const requiredRoundTypes = ['INTERVIEW', 'RESEARCH_SEMINAR', 'TEACHING_DEMONSTRATION'] as const;
  const existingRoundTypes = await HrInterviewRound.findAll({
    where: { candidateId: Number(candidate?.id), status: 'COMPLETED' },
  });
  const completedRoundTypes = new Set(existingRoundTypes.map((round) => String(round.roundType)));
  for (const roundType of requiredRoundTypes) {
    if (completedRoundTypes.has(roundType)) continue;
    candidate = await HrCandidate.findByPk(Number(candidate?.id));
    if (!['SHORTLISTED', 'INTERVIEWING'].includes(String(candidate?.status))) break;
    if (!candidate) throw new Error('Candidate disappeared during assessment scheduling.');
    const roundDate = new Date();
    roundDate.setDate(roundDate.getDate() + 14);
    const scheduled = await adminAgent.post(`/api/v1/admin/hr/recruitment/candidates/${candidate.id}/interviews`)
      .send({
        roundType,
        scheduledAt: roundDate.toISOString(),
        mode: 'IN_PERSON',
        location: 'Fictional Computer Science Board Room',
        panelistEmployeeIds: [Number(hod.employee.id), Number(dean.employee.id), Number(hr.employee.id)],
      })
      .expect(201);
    const roundId = Number(scheduled.body.data.id);
    for (const panel of [hod, dean, hr]) {
      await panel.agent.post(`/api/v1/admin/hr/recruitment/interview-rounds/${roundId}/score`)
        .send({ criteria: { Knowledge: 18, Communication: 17, Contribution: 18 }, recommendation: 'HIRE', notes: 'Persistent fictional panel score.' })
        .expect(201);
    }
    await adminAgent.post(`/api/v1/admin/hr/recruitment/interview-rounds/${roundId}/complete`)
      .send({ remarks: 'Persistent fictional assessment completed.' })
      .expect(200);
  }

  candidate = await HrCandidate.findByPk(Number(candidate?.id));
  if (String(candidate?.status) === 'INTERVIEWING') {
    if (!candidate) throw new Error('Candidate disappeared before selection.');
    const selectionResponse = await adminAgent.post(`/api/v1/admin/hr/recruitment/candidates/${candidate.id}/selection-decision`)
      .send({
        decision: 'SELECTED',
        boardMemberEmployeeIds: [Number(hod.employee.id), Number(dean.employee.id), Number(hr.employee.id)],
        rationale: 'Persistent fictional selection board selected the candidate after completed assessments.',
      });
    if (selectionResponse.status !== 201) {
      throw new Error(`Selection decision failed: ${selectionResponse.status} ${JSON.stringify(selectionResponse.body)}`);
    }
  }

  candidate = await HrCandidate.findByPk(Number(candidate?.id));
  if (candidate?.status === 'SELECTED') {
    const offer = await adminAgent.post(`/api/v1/admin/hr/recruitment/candidates/${candidate.id}/offers`)
      .send({
        designationId: Number(designation.id),
        gradeId: Number(grade.id),
        startDate: '2027-01-15',
        expiresOn: '2026-12-31',
        proposedSalary: 125000,
        onboardingTemplateId: (await hr.agent.get('/api/v1/admin/hr/onboarding/templates').expect(200)).body.data.find((template: { code: string }) => template.code === 'QA-ONBOARDING')?.id,
      });
    if (offer.status !== 201) throw new Error(`Offer creation failed: ${offer.status} ${offer.body.message}`);
  }

  const offer = await HrOffer.findOne({ where: { candidateId: Number(candidate?.id) }, order: [['id', 'DESC']] });
  if (!offer) throw new Error('Offer was not created.');
  if (offer.status === 'DRAFT') {
    await hr.agent.post(`/api/v1/admin/hr/recruitment/offers/${offer.id}/approve`)
      .send({ remarks: 'Persistent fictional HR offer approval.' })
      .expect(200);
  }
  let issuedOffer = await HrOffer.findByPk(Number(offer.id));
  if (issuedOffer?.status === 'APPROVED') {
    const issued = await hr.agent.post(`/api/v1/admin/hr/recruitment/offers/${offer.id}/issue`).send({}).expect(200);
    const acceptanceToken = String(issued.body.data.acceptanceToken);
    await request(app)
      .post(`/api/v1/public/hr/recruitment/offers/${acceptanceToken}/decision`)
      .send({ decision: 'ACCEPT' })
      .expect(200);
  }
  issuedOffer = await HrOffer.findByPk(Number(offer.id));
  if (!['ISSUED', 'ACCEPTED'].includes(String(issuedOffer?.status))) {
    throw new Error(`Offer did not reach ISSUED or ACCEPTED: ${issuedOffer?.status}`);
  }

  candidate = await HrCandidate.findByPk(Number(candidate?.id));
  if (candidate?.status === 'ONBOARDING') {
    const tasksResponse = await adminAgent
      .get(`/api/v1/admin/hr/recruitment/candidates/${candidate.id}/onboarding-tasks`)
      .expect(200);
    for (const task of tasksResponse.body.data as Array<{ id: number; status: string }>) {
      if (task.status === 'PENDING') {
        await adminAgent
          .patch(`/api/v1/admin/hr/recruitment/onboarding/tasks/${task.id}/candidate-status`)
          .send({ status: 'DONE', reason: 'Persistent fictional onboarding task completed.' })
          .expect(200);
      }
    }
    await adminAgent
      .post(`/api/v1/admin/hr/candidates/${candidate.id}/hire`)
      .send({ createAccount: false })
      .expect(201);
  }
  candidate = await HrCandidate.findByPk(Number(candidate?.id));

  console.log(JSON.stringify({
    requisitionNumber: requisition.requisitionNumber,
    requisitionStatus: requisition.status,
    vacancyId: Number(vacancy.id),
    vacancyStatus: vacancy.status,
    vacancySlug: vacancy.slug,
    candidateId: Number(candidate?.id),
    candidateStatus: candidate?.status,
    offerId: Number(offer.id),
    offerStatus: issuedOffer?.status ?? 'UNKNOWN',
  }, null, 2));
}

main()
  .then(async () => sequelize.close())
  .catch(async (error: unknown) => {
    console.error(error);
    await sequelize.close();
    process.exitCode = 1;
  });
