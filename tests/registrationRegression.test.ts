import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Transaction } from 'sequelize';
import { sequelize } from '../src/db/connection.js';
import { AcademicCalendarEvent, CourseCorequisite, CourseEquivalency, CoursePrerequisite, User } from '../src/models/index.js';
import { CourseOffering, CourseOfferingSection, ProgrammeStructureRule } from '../src/models/academicStructure.js';
import { StudentAdmissionRecord } from '../src/models/admissionManagement.js';
import { FinanceSettings, StudentFinanceAccount } from '../src/models/finance/index.js';
import { StudentStatus } from '../src/models/studentSIS.js';
import {
  RegistrationSettings,
  RegistrationWaitlist,
  StudentCourseRegistration,
  StudentRegistrationHistory,
  StudentSemesterProgression,
} from '../src/models/studentRegistration.js';
import { dropStudentCourse, registerStudentForCourse } from '../src/services/courseRegistration/registrationService.js';

function installRegistrationMocks(context: TestContext): {
  createdRegistration: Record<string, unknown> | null;
  section: { id: number; status: string; capacity: number; sectionCode: string; enrolledCount: number; update: (values: Record<string, unknown>) => Promise<void> };
} {
  let createdRegistration: Record<string, unknown> | null = null;
  const section = {
    id: 10,
    offeringId: 30,
    status: 'OPEN',
    capacity: 20,
    sectionCode: 'A',
    enrolledCount: 0,
    update: async function update(values: Record<string, unknown>) {
      Object.assign(this, values);
    },
  };
  const course = { id: 200, code: 'CS201', name: 'Algorithms', creditHours: 3 };
  const semester = { id: 7, termType: 'REGULAR' };
  let registrationCounts = 0;
  const offering = {
    id: 30,
    status: 'OPEN',
    programId: null,
    offeringPurpose: 'REGULAR',
    course,
    semester,
    get(key: string) { return key === 'course' ? course : key === 'semester' ? semester : undefined; },
  };

  context.mock.method(User, 'findByPk', async () => ({ id: 100, isActive: true } as User));
  context.mock.method(StudentStatus, 'findOne', async () => ({ status: 'ACTIVE' } as StudentStatus));
  context.mock.method(StudentAdmissionRecord, 'findOne', async () => null);
  context.mock.method(StudentFinanceAccount, 'findOne', async () => ({ id: 1 } as StudentFinanceAccount));
  context.mock.method(FinanceSettings, 'findOne', async () => ({ graceDays: 0 } as FinanceSettings));
  context.mock.method(RegistrationSettings, 'findOne', async () => ({
    advisorApprovalRequired: false,
    waitlistEnabled: true,
    maxRepeatAttempts: 3,
    dropRefundAfterDeadline: false,
    perCreditFeeAmount: 0,
  } as RegistrationSettings));
  context.mock.method(ProgrammeStructureRule, 'findOne', async () => null);
  context.mock.method(StudentSemesterProgression, 'findOne', async () => null);
  context.mock.method(AcademicCalendarEvent, 'findAll', async () => []);
  context.mock.method(CoursePrerequisite, 'findAll', async () => []);
  context.mock.method(CourseCorequisite, 'findAll', async () => []);
  context.mock.method(CourseEquivalency, 'findAll', async () => []);
  context.mock.method(CourseOfferingSection, 'findOne', async () => section as unknown as CourseOfferingSection);
  context.mock.method(CourseOfferingSection, 'findByPk', async () => section as unknown as CourseOfferingSection);
  context.mock.method(CourseOffering, 'findByPk', async () => offering as unknown as CourseOffering);
  context.mock.method(StudentCourseRegistration, 'findOne', async () => null);
  context.mock.method(StudentCourseRegistration, 'findAll', async () => []);
  context.mock.method(StudentCourseRegistration, 'create', async (values) => {
    createdRegistration = { id: 101, ...values };
    return createdRegistration as unknown as StudentCourseRegistration;
  });
  context.mock.method(StudentCourseRegistration, 'count', async () => {
    registrationCounts += 1;
    return registrationCounts === 1 ? 0 : 1;
  });
  context.mock.method(StudentRegistrationHistory, 'create', async () => ({} as StudentRegistrationHistory));
  context.mock.method(RegistrationWaitlist, 'update', async () => [0]);
  context.mock.method(sequelize, 'query', async (sql) => {
    const statement = String(sql);
    if (statement.includes('FROM academic_registration_windows')) {
      return [{
        id: 1, term_id: 7, status: 'OPEN', opens_at: new Date(Date.now() - 60_000),
        closes_at: new Date(Date.now() + 60_000), min_credit_hours: 9, max_credit_hours: 18,
      }];
    }
    if (statement.includes('FROM student_ledger_entries')) return [{ balance: 0 }];
    if (statement.includes('FROM fee_challans')) return [{ cnt: 0 }];
    if (statement.includes('FROM academic_timetable_slots ats')) return [];
    return [];
  });
  return { get createdRegistration() { return createdRegistration; }, section };
}

test('ordinary registration still creates the enrolled record and updates section count', async (context) => {
  const fixture = installRegistrationMocks(context);
  const transaction = { LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction;

  const result = await registerStudentForCourse({
    studentUserId: 100,
    offeringId: 30,
    sectionId: 10,
    actorUserId: 200,
    transaction,
  });

  assert.equal(result.status, 'REGISTERED');
  assert.equal(result.registration?.id, 101);
  assert.equal(fixture.createdRegistration?.status, 'REGISTERED');
  assert.equal(fixture.createdRegistration?.courseId, 200);
  assert.equal(fixture.section.enrolledCount, 1);
});

test('dropping a registered course still promotes the first eligible waitlisted student', async (context) => {
  const fixture = installRegistrationMocks(context);
  const transaction = { LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction;
  context.mock.method(sequelize, 'transaction', async (_options, callback) => callback(transaction));

  const registration = {
    id: 90,
    studentUserId: 100,
    semesterId: 7,
    sectionId: 10,
    courseOfferingId: 30,
    courseId: 200,
    status: 'REGISTERED',
    credits: 3,
    update: async function update(values: Record<string, unknown>) {
      Object.assign(this, values);
    },
  };
  const waitlistEntry = {
    id: 91,
    studentUserId: 101,
    semesterId: 7,
    courseOfferingId: 30,
    sectionId: 10,
    status: 'WAITING',
    update: async function update(values: Record<string, unknown>) {
      Object.assign(this, values);
    },
  };
  context.mock.method(StudentCourseRegistration, 'findByPk', async () => registration as unknown as StudentCourseRegistration);
  context.mock.method(RegistrationWaitlist, 'findAll', async () => [waitlistEntry as unknown as RegistrationWaitlist]);

  const result = await dropStudentCourse(90, 200, 'Approved add/drop request');

  assert.equal(result.newStatus, 'DROPPED');
  assert.equal(result.promotedStudentUserId, 101);
  assert.equal(registration.status, 'DROPPED');
  assert.equal(waitlistEntry.status, 'PROMOTED');
  assert.equal(waitlistEntry.promotedRegistrationId, 101);
  assert.equal(fixture.section.enrolledCount, 1);
});
