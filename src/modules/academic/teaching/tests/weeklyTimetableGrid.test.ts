import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import { sequelize } from '../../../../db/connection.js';
import { getWeeklyTimetableGrid } from '../controllers/academicSchedulingController.js';

type Slot = Record<string, unknown> & {
  id: number;
  roomId: number;
  employeeId: number;
  cohortId: number;
  sectionId: number;
  status: string;
};

const slots: Slot[] = [
  {
    id: 1, semesterId: 7, sectionInstructorId: 101, cohortSectionId: 501, sectionId: 11,
    roomId: 1, dayOfWeek: 'MONDAY', startTime: '09:00', endTime: '10:00', classType: 'LECTURE',
    status: 'PUBLISHED', courseCode: 'CS101', courseName: 'Programming', offeringSectionCode: 'A',
    cohortSectionCode: 'A', cohortId: 51, cohortCode: 'CS-2026', cohortName: 'Cohort 2026',
    employeeId: 10, employeeNumber: 'E10', instructorName: 'Instructor One', roomCode: 'R1', roomBlock: 'A',
  },
  {
    id: 2, semesterId: 7, sectionInstructorId: 102, cohortSectionId: 502, sectionId: 22,
    roomId: 2, dayOfWeek: 'MONDAY', startTime: '09:30', endTime: '10:30', classType: 'LAB',
    status: 'PUBLISHED', courseCode: 'CS201', courseName: 'Algorithms', offeringSectionCode: 'B',
    cohortSectionCode: 'B', cohortId: 52, cohortCode: 'CS-2027', cohortName: 'Cohort 2027',
    employeeId: 10, employeeNumber: 'E10', instructorName: 'Instructor One', roomCode: 'R2', roomBlock: 'B',
  },
  {
    id: 3, semesterId: 7, sectionInstructorId: 103, cohortSectionId: 503, sectionId: 33,
    roomId: 1, dayOfWeek: 'TUESDAY', startTime: '10:00', endTime: '11:00', classType: 'TUTORIAL',
    status: 'PUBLISHED', courseCode: 'MA101', courseName: 'Mathematics', offeringSectionCode: 'C',
    cohortSectionCode: 'C', cohortId: 53, cohortCode: 'MA-2026', cohortName: 'Math Cohort',
    employeeId: 11, employeeNumber: 'E11', instructorName: 'Instructor Two', roomCode: 'R1', roomBlock: 'A',
  },
  {
    id: 6, semesterId: 7, sectionInstructorId: 106, cohortSectionId: 506, sectionId: 66,
    roomId: 1, dayOfWeek: 'MONDAY', startTime: '09:00', endTime: '10:00', classType: 'LECTURE',
    status: 'PUBLISHED', courseCode: 'CS301', courseName: 'Operating Systems', offeringSectionCode: 'F',
    cohortSectionCode: 'F', cohortId: 56, cohortCode: 'CS-2028', cohortName: 'Cohort 2028',
    employeeId: 16, employeeNumber: 'E16', instructorName: 'Instructor Six', roomCode: 'R1', roomBlock: 'A',
  },
  {
    id: 4, semesterId: 7, sectionInstructorId: 104, cohortSectionId: 504, sectionId: 44,
    roomId: 4, dayOfWeek: 'FRIDAY', startTime: '08:00', endTime: '09:00', classType: 'LECTURE',
    status: 'PLANNED', courseCode: 'PH101', courseName: 'Physics', offeringSectionCode: 'D',
    cohortSectionCode: 'D', cohortId: 54, cohortCode: 'PH-2026', cohortName: 'Physics Cohort',
    employeeId: 14, employeeNumber: 'E14', instructorName: 'Instructor Four', roomCode: 'R4', roomBlock: 'D',
  },
  {
    id: 5, semesterId: 7, sectionInstructorId: 105, cohortSectionId: 505, sectionId: 55,
    roomId: 5, dayOfWeek: 'SATURDAY', startTime: '11:00', endTime: '12:00', classType: 'LECTURE',
    status: 'CANCELLED', courseCode: 'CH101', courseName: 'Chemistry', offeringSectionCode: 'E',
    cohortSectionCode: 'E', cohortId: 55, cohortCode: 'CH-2026', cohortName: 'Chemistry Cohort',
    employeeId: 15, employeeNumber: 'E15', instructorName: 'Instructor Five', roomCode: 'R5', roomBlock: 'E',
  },
];

function request(query: Record<string, unknown>): Request {
  return { query } as unknown as Request;
}

function response() {
  let statusCode = 200;
  let body: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    },
  } as unknown as Response;
  return { res, get statusCode() { return statusCode; }, get body() { return body; } };
}

function mockTimetableQuery(context: TestContext, fixture: Slot[] = slots): Array<{ sql: string; replacements: Record<string, unknown> }> {
  const calls: Array<{ sql: string; replacements: Record<string, unknown> }> = [];
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    calls.push({ sql: String(sql), replacements });
    return fixture.filter((slot) => slot.semesterId === Number(replacements.semesterId));
  });
  return calls;
}

test('weekly grid builds day/time cells, flags overlapping instructor slots, and excludes drafts/cancelled slots by default', async (context) => {
  mockTimetableQuery(context);
  const result = response();

  await getWeeklyTimetableGrid(request({ semesterId: '7' }), result.res);

  assert.equal(result.statusCode, 200);
  const data = (result.body as { data: { total: number; timeSlots: Array<{ startTime: string; endTime: string }>; matrix: Array<{ day: string; cells: Array<{ slots: Array<{ id: number; conflict: boolean }> }> }> } }).data;
  assert.equal(data.total, 4);
  assert.deepEqual(data.timeSlots, [
    { startTime: '09:00', endTime: '09:30' },
    { startTime: '09:30', endTime: '10:00' },
    { startTime: '10:00', endTime: '10:30' },
    { startTime: '10:30', endTime: '11:00' },
  ]);
  const monday = data.matrix.find(({ day }) => day === 'MONDAY');
  assert.ok(monday);
  const overlappingCell = monday.cells.find((cell) => cell.slots.length === 3);
  assert.deepEqual(overlappingCell?.slots.map(({ conflict }) => conflict), [true, true, true]);
  assert.ok(!JSON.stringify(result.body).includes('Chemistry'));
  assert.ok(!JSON.stringify(result.body).includes('Physics'));
});

test('weekly grid accepts a draft-inclusive view and supports room, instructor, cohort/batch, and section filters', async (context) => {
  const calls = mockTimetableQuery(context);
  const cases = [
    { roomId: '1', expectedIds: [1, 3, 6] },
    { roomId: '2', expectedIds: [2] },
    { instructorId: '10', expectedIds: [1, 2] },
    { employeeId: '11', expectedIds: [3] },
    { cohortId: '52', expectedIds: [2] },
    { batchId: '53', expectedIds: [3] },
    { sectionId: '22', expectedIds: [2] },
  ];

  for (const filters of cases) {
    const result = response();
    const filterKey = Object.keys(filters).find((key) => key !== 'expectedIds');
    assert.ok(filterKey);
    await getWeeklyTimetableGrid(request({ semesterId: '7', [filterKey]: filters[filterKey as keyof typeof filters] }), result.res);
    const data = (result.body as { data: { total: number; matrix: Array<{ cells: Array<{ slots: Array<{ id: number }> }> }> } }).data;
    assert.equal(result.statusCode, 200);
    const actualIds = data.matrix.flatMap((day) => day.cells.flatMap((cell) => cell.slots.map(({ id }) => id)));
    assert.deepEqual([...new Set(actualIds)].sort(), filters.expectedIds);
    if (filters.expectedIds.includes(2)) {
      assert.ok(data.matrix.some((day) => day.cells.some((cell) =>
        cell.slots.some(({ id, conflict }) => id === 2 && conflict),
      )));
    }
    assert.ok(calls.at(-1)?.sql.includes('ats.semester_id = :semesterId'));
  }

  const draftResult = response();
  await getWeeklyTimetableGrid(request({ termId: '7', includeDraft: 'true' }), draftResult.res);
  const draftData = (draftResult.body as { data: { total: number } }).data;
  assert.equal(draftData.total, 5);
  assert.ok(calls.at(-1)?.sql.includes("ats.status IN ('PUBLISHED', 'PLANNED')"));
});

test('weekly grid returns an empty six-day matrix when a valid term has no slots', async (context) => {
  mockTimetableQuery(context, []);
  const result = response();

  await getWeeklyTimetableGrid(request({ semesterId: '7' }), result.res);

  const data = (result.body as { data: { total: number; days: string[]; timeSlots: unknown[]; matrix: Array<{ cells: unknown[] }> } }).data;
  assert.equal(result.statusCode, 200);
  assert.equal(data.total, 0);
  assert.equal(data.days.length, 6);
  assert.deepEqual(data.timeSlots, []);
  assert.ok(data.matrix.every(({ cells }) => cells.length === 0));
});

test('weekly grid rejects a missing term and ambiguous filters', async (context) => {
  const calls = mockTimetableQuery(context);
  const missingTerm = response();
  await getWeeklyTimetableGrid(request({ roomId: '1' }), missingTerm.res);
  assert.equal(missingTerm.statusCode, 422);

  const multipleFilters = response();
  await getWeeklyTimetableGrid(request({ semesterId: '7', roomId: '1', sectionId: '11' }), multipleFilters.res);
  assert.equal(multipleFilters.statusCode, 422);
  assert.equal(calls.length, 0);
});
