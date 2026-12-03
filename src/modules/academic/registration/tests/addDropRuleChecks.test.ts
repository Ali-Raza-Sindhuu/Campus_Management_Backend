import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { sequelize } from '../../../../db/connection.js';
import { detailForRequest } from '../services/addDropAdvisorServiceV2.js';
import { ProgrammeStructureRule } from '../../structure/models/academicStructure.js';
import { FinanceSettings } from '../../../finance/index.js';
import { AcademicCalendarEvent } from '../../../../models/index.js';
import { StudentSemesterProgression } from '../models/studentRegistration.js';

type Options = {
  registrations?: Array<Record<string, unknown>>;
  prerequisites?: Array<Record<string, unknown>>;
  capacity?: number;
  registeredCount?: number;
  balance?: number;
  standing?: string | null;
  limit?: { regularLoadMaximum: number; regularLoadExceptionMaximum: number } | null;
  timetableSlots?: Array<Record<string, unknown>>;
  action?: string;
  enrollmentId?: number;
};

const baseRequest = {
  id: 20,
  student_id: 100,
  term_id: 7,
  section_id: 10,
  action: 'ADD',
  swap_from_section_id: null,
  enrollment_id: null,
  advisor_employee_id: null,
  capacity: 30,
  enrolled_count: 0,
  section_status: 'OPEN',
  offering_status: 'OPEN',
  course_id: 200,
  course_code: 'CS201',
  course_name: 'Algorithms',
  course_credits: 3,
  semester_id: 7,
  term_name: 'Fall',
  term_type: 'REGULAR',
  student_name: 'Test Student',
  reason: 'Request to add',
  status: 'PENDING_ADVISOR',
};

function mockDetails(context: TestContext, options: Options = {}): {
  writes: string[];
  settingsCreates: number;
} {
  const writes: string[] = [];
  let settingsCreates = 0;
  context.mock.method(FinanceSettings, 'findOne', async () => ({ graceDays: 0 } as FinanceSettings));
  context.mock.method(FinanceSettings, 'create', async () => {
    settingsCreates += 1;
    throw new Error('read-only request detail must not create finance settings');
  });
  context.mock.method(StudentSemesterProgression, 'findOne', async () =>
    options.standing ? ({ status: options.standing } as StudentSemesterProgression) : null);
  context.mock.method(AcademicCalendarEvent, 'findAll', async () => []);
  context.mock.method(ProgrammeStructureRule, 'findOne', async () =>
    options.limit ? ({
      regularLoadMaximum: options.limit.regularLoadMaximum,
      regularLoadExceptionMaximum: options.limit.regularLoadExceptionMaximum,
      regularLoadMinimum: 9,
      summerLoadMaximum: 9,
    } as ProgrammeStructureRule) : null);
  context.mock.method(sequelize, 'query', async (sql, queryOptions) => {
    const statement = String(sql);
    const replacements = (queryOptions?.replacements ?? {}) as Record<string, unknown>;
    if (/^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(statement.trim())) writes.push(statement);
    if (statement.includes('FROM academic_add_drop_requests r')) {
      return [{
        ...baseRequest,
        capacity: options.capacity ?? 30,
        action: options.action ?? baseRequest.action,
        enrollment_id: options.enrollmentId ?? null,
      }];
    }
    if (statement.includes('FROM student_course_registrations WHERE student_user_id')) return options.registrations ?? [];
    if (statement.includes('COUNT(*) AS registered_count')) return [{ registered_count: options.registeredCount ?? 0 }];
    if (statement.includes('FROM course_prerequisites cp')) return options.prerequisites ?? [];
    if (statement.includes('FROM course_corequisites cc')) return [];
    if (statement.includes('FROM course_equivalencies')) return [];
    if (statement.includes('SELECT degree_id FROM student_admission_records')) return [{ degree_id: 5 }];
    if (statement.includes('SELECT cohort_id, program_id FROM student_admission_records')) return [{ cohort_id: 2, program_id: 3 }];
    if (statement.includes('FROM academic_registration_windows')) {
      return [{
        id: 1, term_id: 7, status: 'OPEN',
        opens_at: new Date(Date.now() - 60_000),
        closes_at: new Date(Date.now() + 60_000),
        min_credit_hours: 9, max_credit_hours: 18,
      }];
    }
    if (statement.includes('SELECT NOW() AS now')) return [{ now: new Date() }];
    if (statement.includes('FROM academic_timetable_slots ats')) {
      const sectionIds = replacements.sectionIds as number[];
      return (options.timetableSlots ?? []).filter((slot) => sectionIds.includes(Number(slot.sectionId)));
    }
    if (statement.includes('FROM student_ledger_entries')) return [{ balance: options.balance ?? 0 }];
    if (statement.includes('FROM fee_challans')) return [{ cnt: 0 }];
    return [];
  });
  return { writes, get settingsCreates() { return settingsCreates; } };
}

function timetableSlot(id: number, sectionId: number, startTime: string, endTime: string) {
  return { id, sectionId, dayOfWeek: 'MONDAY', startTime, endTime, classType: 'LECTURE', roomId: id };
}

test('add request detail reports missing prerequisites, clashes, overload, fee dues, capacity, and standing', async (context) => {
  const mock = mockDetails(context, {
    registrations: [{
      course_id: 40, section_id: 22, semester_id: 7, credits: 15,
      grade: null, status: 'REGISTERED', is_passing: 0,
    }],
    prerequisites: [{
      course_id: 200, prerequisite_course_id: 40, relation_type: 'PREREQUISITE',
      minimum_grade: null, is_mandatory: 1, prerequisite_code: 'CS101', prerequisite_name: 'Programming',
    }],
    capacity: 1,
    registeredCount: 1,
    balance: 100,
    standing: 'SUSPENDED',
    limit: { regularLoadMaximum: 16, regularLoadExceptionMaximum: 17 },
    timetableSlots: [
      timetableSlot(1, 10, '09:00', '10:00'),
      timetableSlot(2, 22, '09:30', '10:30'),
    ],
  });

  const result = await detailForRequest(20);
  const checks = result.ruleChecks as Array<{ rule: string; passed: boolean; message: string; blocking: boolean }>;
  const checkByRule = new Map(checks.map((check) => [check.rule, check]));

  for (const rule of ['PREREQUISITE', 'TIMETABLE', 'CREDIT_LOAD', 'FEE_CLEARANCE', 'SECTION_CAPACITY', 'ACADEMIC_STANDING']) {
    assert.equal(checkByRule.get(rule)?.passed, false, `${rule} should fail`);
    assert.equal(checkByRule.get(rule)?.blocking, true);
    assert.ok(checkByRule.get(rule)?.message);
  }
  assert.deepEqual(mock.writes, []);
  assert.equal(mock.settingsCreates, 0);
});

test('clean add request shows passing rule checks and repeated details are read-only', async (context) => {
  const mock = mockDetails(context);

  const first = await detailForRequest(20);
  const second = await detailForRequest(20);
  const checks = first.ruleChecks as Array<{ rule: string; passed: boolean; blocking: boolean; code: string }>;

  assert.ok(checks.every(({ passed }) => passed));
  assert.ok(checks.every(({ blocking }) => blocking));
  assert.equal((second.ruleChecks as unknown[]).length, checks.length);
  assert.equal(first.seatAvailability && (first.seatAvailability as { enrolled: number }).enrolled, 0);
  assert.deepEqual(mock.writes, []);
  assert.equal(mock.settingsCreates, 0);
});

test('drop detail marks add-registration checks as non-blocking and not applicable', async (context) => {
  mockDetails(context, {
    action: 'DROP',
    enrollmentId: 99,
    registrations: [{
      id: 99, course_id: 200, section_id: 10, semester_id: 7, credits: 12,
      grade: null, status: 'REGISTERED', is_passing: 0,
    }],
  });

  const result = await detailForRequest(20);
  const checks = result.ruleChecks as Array<{ rule: string; passed: boolean; blocking: boolean; message: string }>;
  const checkByRule = new Map(checks.map((check) => [check.rule, check]));
  for (const rule of ['PREREQUISITE', 'TIMETABLE', 'CREDIT_LOAD', 'FEE_CLEARANCE', 'ACADEMIC_STANDING']) {
    const check = checkByRule.get(rule);
    assert.equal(check?.passed, true);
    assert.equal(check?.blocking, false);
    assert.match(check?.message ?? '', /not applicable/i);
  }
  assert.equal(checkByRule.get('ENROLLMENT')?.passed, true);
  assert.equal(checkByRule.get('MINIMUM_CREDIT_LOAD')?.passed, false);
  assert.equal(checkByRule.get('MINIMUM_CREDIT_LOAD')?.blocking, true);
  assert.equal(checkByRule.get('DROP_WINDOW')?.blocking, false);
});
