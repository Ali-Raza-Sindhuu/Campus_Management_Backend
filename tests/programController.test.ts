import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import {
  createProgram,
  getActiveDegreeLevelRule,
  updateProgram,
} from '../src/controllers/programController.js';
import {
  DegreeLevel,
  DegreeLevelRule,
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
  maxDurationSemesters: 14,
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
    get description() { return state.description as string | null; },
    get isActive() { return Boolean(state.isActive); },
    get isPublic() { return Boolean(state.isPublic); },
    get(key: string) { return state[key]; },
    async update(updates: Record<string, unknown>) { Object.assign(state, updates); return this; },
  } as unknown as Program;
}

function stubReferences(context: TestContext): void {
  context.mock.method(Department, 'findOne', async () => ({ id: 3, isActive: true } as Department));
  context.mock.method(DegreeLevel, 'findOne', async () => ({ id: 1, isActive: true } as DegreeLevel));
}

test('create stores valid Program fields and returns active-rule CGPA', async (context) => {
  stubReferences(context);
  context.mock.method(Program, 'findOne', async () => null);
  context.mock.method(DegreeLevelRule, 'findAll', async () => [{
    id: 8,
    degreeLevelId: 1,
    minCgpa: 2,
    effectiveFrom: '2023-08-01',
  } as DegreeLevelRule]);
  const saved = programRecord({
    ...validInput,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science' },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  context.mock.method(Program, 'create', async () => saved);
  context.mock.method(Program, 'findByPk', async () => saved);

  const result = response();
  await createProgram(request(validInput), result.res);

  assert.equal(result.statusCode, 201);
  const payload = result.body as { success: boolean; data: { minCgpa: number; degreeLevelName: string } };
  assert.equal(payload.success, true);
  assert.equal(payload.data.minCgpa, 2);
  assert.equal(payload.data.degreeLevelName, 'Bachelor of Science');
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
  context.mock.method(DegreeLevelRule, 'findAll', async () => []);
  const saved = programRecord({
    ...validInput,
    id: 11,
    department: { id: 3, name: 'Computer Science' },
    degreeLevel: { id: 1, code: 'BS', name: 'Bachelor of Science' },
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

  assert.equal(result.statusCode, 200);
  const payload = result.body as { data: { durationSemesters: number; totalCreditHours: number } };
  assert.equal(payload.data.durationSemesters, 9);
  assert.equal(payload.data.totalCreditHours, 135);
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
  context.mock.method(DegreeLevel, 'findOne', async () => ({ id: 1, isActive: true } as DegreeLevel));
  context.mock.method(DegreeLevelRule, 'findOne', async (options) => {
    assert.equal(options?.where?.isPublished, true);
    assert.ok(options?.where?.effectiveFrom);
    assert.equal(options?.order?.[0]?.[0], 'effectiveFrom');
    return {
      id: 9,
      degreeLevelId: 1,
      minCgpa: 2.5,
      defaultDurationSemesters: 4,
      defaultMaxDurationSemesters: 8,
      defaultTotalCreditHours: 30,
      effectiveFrom: '2023-08-01',
    } as DegreeLevelRule;
  });

  const result = response();
  await getActiveDegreeLevelRule(request({}, '1'), result.res);

  assert.equal(result.statusCode, 200);
  const payload = result.body as { data: { minCgpa: number; defaultTotalCreditHours: number } };
  assert.equal(payload.data.minCgpa, 2.5);
  assert.equal(payload.data.defaultTotalCreditHours, 30);
});
