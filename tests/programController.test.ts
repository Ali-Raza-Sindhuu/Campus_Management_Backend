import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import {
  createProgram,
  getProgram,
  getActiveDegreeLevelRule,
  listPrograms,
  updateProgram,
} from '../src/controllers/programController.js';
import {
  DegreeLevel,
  Department,
  Program,
} from '../src/models/index.js';

const validInput = {
  code: 'BSCS',
  shortName: 'BS Computer Science',
  name: 'Bachelor of Science in Computer Science',
  departmentId: 3,
  degreeLevelId: 1,
  launchedOn: '2024-09-01',
  durationSemesters: 8,
  maxDurationSemesters: 20,
  totalCreditHours: 130,
  description: 'Computer science program',
  isActive: true,
};

function request(body: unknown, id?: string): Request {
  return {
    body,
    params: id ? { id } : {},
    query: {},
  } as unknown as Request;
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

function programRecord(values: Record<string, unknown>): Program {
  const state = { ...values };
  return {
    get id() { return Number(state.id); },
    get code() { return String(state.code); },
    get shortName() { return String(state.shortName); },
    get name() { return String(state.name); },
    get departmentId() { return Number(state.departmentId); },
    get degreeLevelId() { return Number(state.degreeLevelId); },
    get launchedOn() { return state.launchedOn as string | null; },
    get durationSemesters() { return Number(state.durationSemesters); },
    get maxDurationSemesters() { return Number(state.maxDurationSemesters); },
    get totalCreditHours() { return Number(state.totalCreditHours); },
    get minGraduationCgpa() { return state.minGraduationCgpa as number | null; },
    get description() { return state.description as string | null; },
    get isActive() { return Boolean(state.isActive); },
    get isPublic() { return Boolean(state.isPublic); },
    get(key: string) { return state[key]; },
    async update(updates: Record<string, unknown>) { Object.assign(state, updates); return this; },
  } as unknown as Program;
}

function stubReferences(context: TestContext): void {
  context.mock.method(Department, 'findOne', async () => ({ id: 3, isActive: true } as Department));
  const degreeLevel = {
    id: 1,
    code: 'BS',
    name: 'Bachelor of Science',
    status: 'active',
    minGraduationCgpa: 2,
    defaultDurationSemesters: 8,
    maxDurationSemesters: 20,
    minCreditHours: 130,
    maxCreditHours: 180,
  } as unknown as DegreeLevel;
  context.mock.method(DegreeLevel, 'findOne', async () => degreeLevel);
  context.mock.method(DegreeLevel, 'findByPk', async () => degreeLevel);
}

test('create stores valid Program fields and returns active-rule CGPA', async (context) => {
  stubReferences(context);
  context.mock.method(Program, 'findOne', async () => null);
  const saved = programRecord({
    ...validInput,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science', minGraduationCgpa: 2 },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  let created: Record<string, unknown> | undefined;
  context.mock.method(Program, 'create', async (values) => {
    created = values as Record<string, unknown>;
    return saved;
  });
  context.mock.method(Program, 'findByPk', async () => saved);

  const result = response();
  await createProgram(request(validInput), result.res);

  assert.equal(result.statusCode, 201, JSON.stringify(result.body));
  const payload = result.body as { success: boolean; data: { minGraduationCgpa: number; degreeLevelName: string } };
  assert.equal(payload.success, true);
  assert.equal(payload.data.minGraduationCgpa, 2);
  assert.equal(payload.data.degreeLevelName, 'Bachelor of Science');
  assert.equal(created?.minGraduationCgpa, 2);
});

test('create rejects a program minimum below the degree-level minimum', async (context) => {
  stubReferences(context);
  const result = response();
  await createProgram(request({ ...validInput, minGraduationCgpa: 1.99 }), result.res);

  assert.equal(result.statusCode, 400);
  const payload = result.body as { errors: Array<{ path: string[] }> };
  assert.ok(payload.errors.some((issue) => issue.path.includes('minGraduationCgpa')));
});

test('create accepts a program minimum equal to or above the degree-level minimum', async (context) => {
  stubReferences(context);
  context.mock.method(Program, 'findOne', async () => null);
  const saved = programRecord({
    ...validInput,
    minGraduationCgpa: 2.5,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science', minGraduationCgpa: 2 },
  });
  let created: Record<string, unknown> | undefined;
  context.mock.method(Program, 'create', async (values) => {
    created = values as Record<string, unknown>;
    return saved;
  });
  context.mock.method(Program, 'findByPk', async () => saved);

  const result = response();
  await createProgram(request({ ...validInput, minGraduationCgpa: 2.5 }), result.res);

  assert.equal(result.statusCode, 201, JSON.stringify(result.body));
  assert.equal(created?.minGraduationCgpa, 2.5);
  const payload = result.body as { data: { minGraduationCgpa: number } };
  assert.equal(payload.data.minGraduationCgpa, 2.5);
});

test('update rejects maximum duration shorter than duration with a field error', async (context) => {
  const existing = programRecord({ ...validInput, id: 11 });
  context.mock.method(Program, 'findByPk', async () => existing);
  const result = response();
  await updateProgram(request({ ...validInput, maxDurationSemesters: 6 }, '11'), result.res);

  assert.equal(result.statusCode, 400);
  const payload = result.body as { errors: Array<{ path: string[] }> };
  assert.ok(payload.errors.some((issue) => issue.path.includes('maxDurationSemesters')));
});

test('update persists changed identity and graduation fields', async (context) => {
  stubReferences(context);
  context.mock.method(Program, 'findOne', async () => null);
  const saved = programRecord({
    ...validInput,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science', minGraduationCgpa: 2 },
  });
  context.mock.method(Program, 'findByPk', async () => saved);

  const result = response();
  await updateProgram(request({
    ...validInput,
    shortName: 'Computer Science',
    durationSemesters: 9,
    maxDurationSemesters: 15,
    totalCreditHours: 135,
  }, '11'), result.res);

  assert.equal(result.statusCode, 200, JSON.stringify(result.body));
  const payload = result.body as { data: { durationSemesters: number; totalCreditHours: number } };
  assert.equal(payload.data.durationSemesters, 9);
  assert.equal(payload.data.totalCreditHours, 135);
});

test('existing program minimum remains a snapshot when degree-level minimum changes', async () => {
  const { effectiveProgramMinimumCgpa, resolveProgramMinimumCgpa } = await import('../src/services/programMinimumCgpa.js');
  assert.equal(resolveProgramMinimumCgpa({ minGraduationCgpa: 2.5 } as DegreeLevel), 2.5);
  assert.equal(effectiveProgramMinimumCgpa(2, 2.5), 2);
});

test('updating other program fields preserves an existing CGPA snapshot after the degree rule changes', async (context) => {
  stubReferences(context);
  context.mock.method(Program, 'findOne', async () => null);
  const existing = programRecord({
    ...validInput,
    minGraduationCgpa: 2,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science', minGraduationCgpa: 2.5 },
  });
  context.mock.method(Program, 'findByPk', async () => existing);

  const result = response();
  await updateProgram(request({ ...validInput, shortName: 'Computing' }, '11'), result.res);

  assert.equal(result.statusCode, 200, JSON.stringify(result.body));
  assert.equal(existing.minGraduationCgpa, 2);
});

test('create still rejects credit hours outside the degree-level rule', async (context) => {
  stubReferences(context);
  const result = response();
  await createProgram(request({ ...validInput, totalCreditHours: 120 }), result.res);

  assert.equal(result.statusCode, 400);
  const payload = result.body as { errors: Array<{ path: string[] }> };
  assert.ok(payload.errors.some((issue) => issue.path.includes('totalCreditHours')));
});

test('create returns field-level errors for malformed code and a future launch date', async () => {
  const result = response();
  await createProgram(request({
    ...validInput,
    code: 'bscs',
    launchedOn: '2999-01-01',
  }), result.res);

  assert.equal(result.statusCode, 400);
  const payload = result.body as { errors: Array<{ path: string[] }> };
  assert.ok(payload.errors.some((issue) => issue.path.includes('code')));
  assert.ok(payload.errors.some((issue) => issue.path.includes('launchedOn')));
});

test('active-rule lookup returns the published rule effective today', async (context) => {
  context.mock.method(DegreeLevel, 'findOne', async () => ({
    id: 1,
    status: 'active',
    minGraduationCgpa: 2.5,
    defaultDurationSemesters: 4,
    maxDurationSemesters: 8,
    minCreditHours: 30,
    maxCreditHours: 180,
  } as unknown as DegreeLevel));

  const result = response();
  await getActiveDegreeLevelRule(request({}, '1'), result.res);

  assert.equal(result.statusCode, 200);
  const payload = result.body as { data: { minCgpa: number; defaultTotalCreditHours: number } };
  assert.equal(payload.data.minCgpa, 2.5);
  assert.equal(payload.data.defaultTotalCreditHours, 30);
});

test('program list and get retain existing fields and add the stored minimum rule', async (context) => {
  const saved = programRecord({
    ...validInput,
    minGraduationCgpa: 2.25,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science', minGraduationCgpa: 2 },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-02T00:00:00.000Z',
  });
  context.mock.method(Program, 'findAndCountAll', async () => ({ rows: [saved], count: 1 }));
  context.mock.method(Program, 'findByPk', async () => saved);

  const listed = response();
  await listPrograms(request({}), listed.res);
  const listPayload = listed.body as { data: Array<Record<string, unknown>> };
  assert.equal(listed.statusCode, 200);
  assert.equal(listPayload.data[0].code, 'BSCS');
  assert.equal(listPayload.data[0].departmentName, 'Computer Science');
  assert.equal(listPayload.data[0].minGraduationCgpa, 2.25);

  const fetched = response();
  await getProgram(request({}, '11'), fetched.res);
  const getPayload = fetched.body as { data: Record<string, unknown> };
  assert.equal(fetched.statusCode, 200);
  assert.equal(getPayload.data.degreeLevelName, 'Bachelor of Science');
  assert.equal(getPayload.data.minGraduationCgpa, 2.25);
});
