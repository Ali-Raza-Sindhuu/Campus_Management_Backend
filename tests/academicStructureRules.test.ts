import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import {
  createProgram as createAcademicProgram,
  createDepartment,
  updateAcademicUnit,
  updateDepartment,
} from '../src/controllers/academicController.js';
import { AcademicUnit, Degree, DegreeLevel, Department, Program } from '../src/models/index.js';

function request(body: unknown, id?: string): Request {
  return { body, params: id ? { id } : {}, query: {} } as unknown as Request;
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

const departmentInput = { name: 'Computer Science', code: 'CS', academicUnitId: 7 };

test('department creation rejects missing faculty assignment', async () => {
  const result = response();
  await createDepartment(request({ name: 'Computer Science', code: 'CS' }), result.res);

  assert.equal(result.statusCode, 400);
  assert.match(JSON.stringify(result.body), /faculty academic unit is required/i);
});

test('department creation rejects inactive and non-faculty academic units', async (context) => {
  const units: Record<number, { id: number; unitType: string; isActive: boolean }> = {
    7: { id: 7, unitType: 'FACULTY', isActive: false },
    8: { id: 8, unitType: 'SCHOOL', isActive: true },
  };
  context.mock.method(AcademicUnit, 'findOne', async (options) => {
    const where = options?.where as Record<string, unknown>;
    const unit = units[Number(where.id)];
    return unit?.unitType === where.unitType && unit.isActive === where.isActive
      ? unit as AcademicUnit
      : null;
  });

  const inactive = response();
  await createDepartment(request({ ...departmentInput, academicUnitId: 7 }), inactive.res);
  assert.equal(inactive.statusCode, 400);

  const notFaculty = response();
  await createDepartment(request({ ...departmentInput, academicUnitId: 8 }), notFaculty.res);
  assert.equal(notFaculty.statusCode, 400);
});

test('department creation stores a validated active faculty assignment', async (context) => {
  context.mock.method(AcademicUnit, 'findOne', async () => ({
    id: 7,
    unitType: 'FACULTY',
    isActive: true,
  } as AcademicUnit));
  let created: Record<string, unknown> | undefined;
  context.mock.method(Department, 'create', async (values) => {
    created = values as Record<string, unknown>;
    return { id: 22, ...values } as Department;
  });

  const result = response();
  await createDepartment(request(departmentInput), result.res);

  assert.equal(result.statusCode, 201);
  assert.equal(created?.academicUnitId, 7);
});

test('department update retains its faculty when the partial request omits it', async (context) => {
  const state: Record<string, unknown> = { id: 22, academicUnitId: 7, name: 'Computer Science' };
  const row = {
    get id() { return state.id; },
    get academicUnitId() { return state.academicUnitId; },
    async update(values: Record<string, unknown>) { Object.assign(state, values); return this; },
  } as unknown as Department;
  context.mock.method(Department, 'findByPk', async () => row);
  context.mock.method(AcademicUnit, 'findOne', async () => ({ id: 7, unitType: 'FACULTY', isActive: true } as AcademicUnit));

  const result = response();
  await updateDepartment(request({ name: 'Computing' }, '22'), result.res);

  assert.equal(result.statusCode, 200);
  assert.equal(state.academicUnitId, 7);
  assert.equal(state.name, 'Computing');
});

test('faculty deactivation is rejected while active departments remain', async (context) => {
  context.mock.method(AcademicUnit, 'findByPk', async () => ({
    id: 7,
    unitType: 'FACULTY',
    isActive: true,
    parentId: null,
    headUserId: null,
  } as AcademicUnit));
  context.mock.method(Department, 'count', async () => 1);

  const result = response();
  await updateAcademicUnit(request({ isActive: false }, '7'), result.res);

  assert.equal(result.statusCode, 400);
  assert.match(JSON.stringify(result.body), /active departments/i);
});

test('academic program creation rejects a minimum below its degree-level rule', async (context) => {
  context.mock.method(Department, 'findOne', async () => ({ id: 2, isActive: true } as Department));
  context.mock.method(Degree, 'findByPk', async () => ({
    id: 3,
    abbreviation: 'BS',
    degreeTypeId: null,
  } as Degree));
  context.mock.method(DegreeLevel, 'findOne', async () => ({
    id: 8,
    minGraduationCgpa: 2,
  } as DegreeLevel));
  context.mock.method(Program, 'create', async () => {
    throw new Error('Program should not be created for an invalid CGPA rule');
  });

  const result = response();
  await createAcademicProgram(request({
    departmentId: 2,
    degreeId: 3,
    name: 'Bachelor of Science in Computing',
    code: 'BSCS',
    minGraduationCgpa: 1.9,
  }), result.res);

  assert.equal(result.statusCode, 400);
  assert.match(JSON.stringify(result.body), /below the degree-level minimum/i);
});

