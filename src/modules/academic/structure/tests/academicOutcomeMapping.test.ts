import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { Request, Response } from 'express';
import type { QueryInterface, Transaction } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { up as createOutcomeMappings, down as dropOutcomeMappings } from '../../../../db/migrations/347-clo-plo-mapping.js';
import { deleteLearningOutcome, listLearningOutcomes } from '../controllers/academicStructureWorkflowController.js';
import { CloPloMapping, ProgramLearningOutcome } from '../models/academicStructure.js';
import { Program } from '../../../../models/index.js';
import {
  archiveProgramLearningOutcome,
  createCloPloMapping,
  createProgramLearningOutcome,
  deleteCloPloMapping,
  listMappingsByCourse,
  listMappingsByPlo,
  programCloPloCoverage,
  replaceCourseMappings,
  updateCloPloMappingLevel,
  type CloPloMappingInput,
} from '../services/academicOutcomeMappingService.js';
import { ConflictError, NotFoundError } from '../../../../lib/errors.js';

type Seed = {
  courses: Array<{ id: number; code: string; name: string }>;
  clos: Array<{ id: number; course_id: number; code: string; outcome: string; position: number }>;
  plos: Array<{ id: number; program_id: number; code: string; title: string; description: string | null; status: 'ACTIVE' | 'ARCHIVED' }>;
  memberships: Array<{ courseId: number; programId: number }>;
};

const seed: Seed = {
  courses: [
    { id: 10, code: 'CS101', name: 'Programming I' },
    { id: 20, code: 'CS201', name: 'Data Structures' },
  ],
  clos: [
    { id: 101, course_id: 10, code: 'CLO-1', outcome: 'Explain programming basics', position: 1 },
    { id: 102, course_id: 10, code: 'CLO-2', outcome: 'Build a small program', position: 2 },
    { id: 201, course_id: 20, code: 'CLO-1', outcome: 'Analyze data structures', position: 1 },
    { id: 202, course_id: 20, code: 'CLO-2', outcome: 'Implement algorithms', position: 2 },
  ],
  plos: [
    { id: 1, program_id: 100, code: 'PLO-1', title: 'Knowledge', description: null, status: 'ACTIVE' },
    { id: 2, program_id: 100, code: 'PLO-2', title: 'Problem solving', description: null, status: 'ACTIVE' },
    { id: 3, program_id: 100, code: 'PLO-3', title: 'Communication', description: null, status: 'ACTIVE' },
  ],
  memberships: [
    { courseId: 10, programId: 100 },
    { courseId: 20, programId: 100 },
  ],
};

type FakeTransaction = Transaction & {
  stagedMappings: CloPloMappingInput[];
  LOCK: { UPDATE: string };
};

function request(params: Record<string, string> = {}): Request {
  return { params, query: {} } as unknown as Request;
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

function mockTransaction(context: TestContext): void {
  context.mock.method(sequelize, 'transaction', async (callback) =>
    callback({ LOCK: { UPDATE: 'UPDATE' } } as unknown as Transaction));
}

function mockMappingQueries(context: TestContext, fixture: Seed = seed): void {
  context.mock.method(Program, 'findByPk', async (programId) => ({ id: Number(programId) } as Program));
  context.mock.method(sequelize, 'query', async (sql, options) => {
    const replacements = (options?.replacements ?? {}) as Record<string, unknown>;
    if (sql.includes('SELECT id FROM courses')) {
      const course = fixture.courses.find(({ id }) => id === Number(replacements.courseId));
      return course ? [{ id: course.id }] : [];
    }
    if (sql.includes('FROM course_learning_outcomes WHERE id IN')) {
      const ids = replacements.cloIds as number[];
      return fixture.clos.filter(({ id }) => ids.includes(id));
    }
    if (sql.includes('FROM program_learning_outcomes WHERE id IN')) {
      const ids = replacements.ploIds as number[];
      return fixture.plos.filter(({ id }) => ids.includes(id));
    }
    if (sql.includes('SELECT DISTINCT cu.program_id')) {
      const courseId = Number(replacements.courseId);
      return fixture.memberships
        .filter((membership) => membership.courseId === courseId)
        .map(({ programId }) => ({ program_id: programId }));
    }
    if (sql.includes('INSERT INTO audit_logs')) return [];
    return [];
  });
}

function duplicateError(): Error {
  return Object.assign(new Error('duplicate'), { name: 'SequelizeUniqueConstraintError' });
}

test('PLO creation stores a normalized active outcome using the seeded program', async (context) => {
  mockTransaction(context);
  context.mock.method(Program, 'findByPk', async () => ({ id: 100 } as Program));
  context.mock.method(ProgramLearningOutcome, 'create', async (values) => ({
    id: 1,
    ...values,
  } as ProgramLearningOutcome));
  context.mock.method(sequelize, 'query', async () => []);

  const row = await createProgramLearningOutcome(100, {
    code: ' plo-1 ',
    title: ' Knowledge ',
  }, 7);

  assert.equal(row.code, 'PLO-1');
  assert.equal(row.title, 'Knowledge');
  assert.equal(row.status, 'ACTIVE');
});

test('PLO create and archive validation reject duplicates, version conflicts, and mappings without force', async (context) => {
  mockTransaction(context);
  context.mock.method(Program, 'findByPk', async () => ({ id: 100 } as Program));
  context.mock.method(ProgramLearningOutcome, 'create', async () => { throw duplicateError(); });
  context.mock.method(sequelize, 'query', async () => []);
  await assert.rejects(
    createProgramLearningOutcome(100, { code: 'PLO-1', title: 'Knowledge' }, null),
    (error: unknown) => error instanceof ConflictError && /already exists/.test(error.message),
  );

  const stalePlo = { id: 1, programId: 100, status: 'ACTIVE', version: 2 } as ProgramLearningOutcome;
  context.mock.method(ProgramLearningOutcome, 'findOne', async () => stalePlo);
  await assert.rejects(
    archiveProgramLearningOutcome(100, 1, 1, false, null),
    (error: unknown) => error instanceof ConflictError && /changed by another request/.test(error.message),
  );

  context.mock.method(ProgramLearningOutcome, 'findOne', async () => ({ ...stalePlo, version: 1 }));
  context.mock.method(CloPloMapping, 'count', async () => 1);
  await assert.rejects(
    archiveProgramLearningOutcome(100, 1, 1, false, null),
    (error: unknown) => error instanceof ConflictError && /confirm force/.test(error.message),
  );
});

test('force archiving a mapped PLO removes mappings and advances its version', async (context) => {
  mockTransaction(context);
  const state = { status: 'ACTIVE' as const, version: 4 };
  const row = {
    id: 1,
    status: 'ACTIVE',
    version: 4,
    async update(changes: Record<string, unknown>) {
      Object.assign(state, changes);
      Object.assign(this, changes);
      return this;
    },
  } as unknown as ProgramLearningOutcome;
  context.mock.method(ProgramLearningOutcome, 'findOne', async () => row);
  context.mock.method(CloPloMapping, 'count', async () => 2);
  let removed = false;
  context.mock.method(CloPloMapping, 'destroy', async () => { removed = true; return 2; });
  context.mock.method(sequelize, 'query', async () => []);

  const result = await archiveProgramLearningOutcome(100, 1, 4, true, 7);

  assert.deepEqual(result, { id: 1, status: 'ARCHIVED', removedMappings: 2, version: 5 });
  assert.deepEqual(state, { status: 'ARCHIVED', version: 5 });
  assert.equal(removed, true);
});

test('CLO maps to a PLO in the same program and mapping levels are persisted', async (context) => {
  mockTransaction(context);
  mockMappingQueries(context);
  let created: Record<string, unknown> | undefined;
  context.mock.method(CloPloMapping, 'create', async (values) => {
    created = values as Record<string, unknown>;
    return { id: 51, ...values } as CloPloMapping;
  });

  const mapping = await createCloPloMapping(10, { cloId: 101, ploId: 1, level: 3 }, 7);

  assert.equal(mapping.id, 51);
  assert.deepEqual(created, { cloId: 101, ploId: 1, level: 3 });
});

test('mapping lists by course and PLO, and mapping level updates/deletes persist', async (context) => {
  mockTransaction(context);
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('SELECT id FROM courses')) return [{ id: 10 }];
    if (sql.includes('FROM clo_plo_mappings m')) return [{ id: 51, cloId: 101, ploId: 1, level: 2 }];
    if (sql.includes('INSERT INTO audit_logs')) return [];
    return [];
  });
  context.mock.method(ProgramLearningOutcome, 'findByPk', async () => ({
    id: 1,
    status: 'ACTIVE',
  } as ProgramLearningOutcome));
  const state = { level: 2, destroyed: false };
  const row = {
    id: 51,
    cloId: 101,
    ploId: 1,
    async update(changes: Record<string, unknown>) {
      Object.assign(state, changes);
      return this;
    },
    async destroy() {
      state.destroyed = true;
      return this;
    },
  } as unknown as CloPloMapping;
  context.mock.method(CloPloMapping, 'findByPk', async () => row);

  const courseRows = await listMappingsByCourse(10);
  const ploRows = await listMappingsByPlo(1);
  await updateCloPloMappingLevel(51, 3, 7);
  await deleteCloPloMapping(51, 7);

  assert.equal(courseRows.length, 1);
  assert.equal(ploRows.length, 1);
  assert.equal(state.level, 3);
  assert.equal(state.destroyed, true);
});

test('mapping rejects duplicate pairs, deleted CLOs, archived PLOs, and courses outside the PLO program', async (context) => {
  const mapping: CloPloMappingInput = { cloId: 101, ploId: 1, level: 2 };
  mockTransaction(context);
  mockMappingQueries(context);
  context.mock.method(CloPloMapping, 'create', async () => { throw duplicateError(); });
  await assert.rejects(
    createCloPloMapping(10, mapping, null),
    (error: unknown) => error instanceof ConflictError && /already mapped/.test(error.message),
  );

  const deletedClo = { ...seed, clos: seed.clos.filter(({ id }) => id !== 101) };
  mockMappingQueries(context, deletedClo);
  await assert.rejects(
    createCloPloMapping(10, mapping, null),
    (error: unknown) => error instanceof NotFoundError && /CLOs/.test(error.message),
  );

  const archivedPlo = {
    ...seed,
    plos: seed.plos.map((plo) => plo.id === 1 ? { ...plo, status: 'ARCHIVED' as const } : plo),
  };
  mockMappingQueries(context, archivedPlo);
  await assert.rejects(
    createCloPloMapping(10, mapping, null),
    (error: unknown) => error instanceof ConflictError && /archived PLO/.test(error.message),
  );

  const outsideProgram = {
    ...seed,
    plos: seed.plos.map((plo) => plo.id === 1 ? { ...plo, program_id: 200 } : plo),
  };
  mockMappingQueries(context, outsideProgram);
  await assert.rejects(
    createCloPloMapping(10, mapping, null),
    (error: unknown) => error instanceof ConflictError && /curriculum/.test(error.message),
  );
});

test('bulk mapping replacement commits as one set and rolls back after an injected insert failure', async (context) => {
  mockMappingQueries(context);
  const previous = [{ cloId: 999, ploId: 2, level: 1 }];
  let committed = previous.slice();
  context.mock.method(sequelize, 'transaction', async (callback) => {
    const transaction = {
      LOCK: { UPDATE: 'UPDATE' },
      stagedMappings: committed.slice(),
    } as FakeTransaction;
    const result = await callback(transaction);
    committed = transaction.stagedMappings;
    return result;
  });
  context.mock.method(sequelize, 'query', async (sql, options) => {
    if (sql.includes('SELECT id FROM courses')) return [{ id: 10 }];
    if (sql.includes('course_learning_outcomes WHERE id IN')) return seed.clos.filter(({ id }) => id === 101 || id === 102);
    if (sql.includes('program_learning_outcomes WHERE id IN')) return seed.plos.filter(({ id }) => id === 1 || id === 2);
    if (sql.includes('SELECT DISTINCT cu.program_id')) return [{ program_id: 100 }];
    if (sql.includes('DELETE mapping FROM clo_plo_mappings')) {
      const transaction = options?.transaction as unknown as FakeTransaction;
      transaction.stagedMappings = [];
    }
    return [];
  });
  let insertCount = 0;
  context.mock.method(CloPloMapping, 'create', async (values, options) => {
    insertCount += 1;
    if (insertCount === 2) throw new Error('injected mapping insert failure');
    const transaction = options?.transaction as unknown as FakeTransaction;
    transaction.stagedMappings.push(values as CloPloMappingInput);
    return { id: insertCount, ...values } as CloPloMapping;
  });

  const replacements = [
    { cloId: 101, ploId: 1, level: 1 },
    { cloId: 102, ploId: 2, level: 2 },
  ];
  await assert.rejects(replaceCourseMappings(10, replacements, null), /injected mapping insert failure/);
  assert.deepEqual(committed, previous);

  insertCount = 0;
  context.mock.restoreAll();
  mockMappingQueries(context);
  context.mock.method(sequelize, 'transaction', async (callback) => {
    const transaction = { LOCK: { UPDATE: 'UPDATE' }, stagedMappings: committed.slice() } as FakeTransaction;
    const result = await callback(transaction);
    committed = transaction.stagedMappings;
    return result;
  });
  context.mock.method(sequelize, 'query', async (sql, options) => {
    if (sql.includes('SELECT id FROM courses')) return [{ id: 10 }];
    if (sql.includes('course_learning_outcomes WHERE id IN')) return seed.clos.filter(({ id }) => id === 101 || id === 102);
    if (sql.includes('program_learning_outcomes WHERE id IN')) return seed.plos.filter(({ id }) => id === 1 || id === 2);
    if (sql.includes('SELECT DISTINCT cu.program_id')) return [{ program_id: 100 }];
    if (sql.includes('DELETE mapping FROM clo_plo_mappings')) {
      (options?.transaction as unknown as FakeTransaction).stagedMappings = [];
    }
    return [];
  });
  context.mock.method(CloPloMapping, 'create', async (values, options) => {
    const transaction = options?.transaction as unknown as FakeTransaction;
    transaction.stagedMappings.push(values as CloPloMappingInput);
    return { id: transaction.stagedMappings.length, ...values } as CloPloMapping;
  });
  const result = await replaceCourseMappings(10, replacements, null);
  assert.equal(result.mappingCount, 2);
  assert.deepEqual(committed, replacements);
});

test('coverage reports zero-mapping PLOs and courses with any unmapped CLOs', async (context) => {
  context.mock.method(Program, 'findByPk', async () => ({ id: 100 } as Program));
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('LEFT JOIN clo_plo_mappings m ON m.plo_id')) {
      return [
        { id: 1, code: 'PLO-1', title: 'Knowledge', description: null, status: 'ACTIVE', mapping_id: 1, level: 2, clo_id: 101, clo_code: 'CLO-1', clo_title: 'Basics', course_id: 10, course_code: 'CS101', course_name: 'Programming I' },
        { id: 2, code: 'PLO-2', title: 'Problem solving', description: null, status: 'ACTIVE', mapping_id: null, level: null, clo_id: null, clo_code: null, clo_title: null, course_id: null, course_code: null, course_name: null },
        { id: 3, code: 'PLO-3', title: 'Communication', description: null, status: 'ACTIVE', mapping_id: null, level: null, clo_id: null, clo_code: null, clo_title: null, course_id: null, course_code: null, course_name: null },
      ];
    }
    return [
      { course_id: 10, course_code: 'CS101', course_name: 'Programming I', clo_count: 2, mapped_clo_count: 1 },
      { course_id: 20, course_code: 'CS201', course_name: 'Data Structures', clo_count: 2, mapped_clo_count: 0 },
    ];
  });

  const coverage = await programCloPloCoverage(100);

  assert.deepEqual(coverage.unmappedPlos, [
    { id: 2, code: 'PLO-2', title: 'Problem solving' },
    { id: 3, code: 'PLO-3', title: 'Communication' },
  ]);
  assert.deepEqual(coverage.unmappedCourses, [
    { courseId: 10, courseCode: 'CS101', courseName: 'Programming I', cloCount: 2, mappedCloCount: 1, unmappedCloCount: 1, hasUnmappedClos: true },
    { courseId: 20, courseCode: 'CS201', courseName: 'Data Structures', cloCount: 2, mappedCloCount: 0, unmappedCloCount: 2, hasUnmappedClos: true },
  ]);
  assert.equal(coverage.attainment, null);
});

test('migration creates unique relationships with CLO delete cascade and documents a lossy rollback', async () => {
  const tables = new Map<string, Record<string, unknown>>();
  const indexes: Array<{ table: string; fields: string[]; options: { name: string; unique?: boolean } }> = [];
  const dropped: string[] = [];
  const queryInterface = {
    tableExists: async () => false,
    createTable: async (name: string, definition: Record<string, unknown>) => { tables.set(name, definition); },
    showIndex: async (table: string) => indexes.filter((index) => index.table === table).map(({ options }) => ({ name: options.name })),
    addIndex: async (table: string, fields: string[], options: { name: string; unique?: boolean }) => {
      indexes.push({ table, fields, options });
    },
    dropTable: async (name: string) => { dropped.push(name); },
  };
  await createOutcomeMappings(queryInterface as unknown as QueryInterface);

  const mappings = tables.get('clo_plo_mappings')!;
  const cloId = mappings.clo_id as { references: { model: string }; onDelete: string };
  assert.equal(cloId.references.model, 'course_learning_outcomes');
  assert.equal(cloId.onDelete, 'CASCADE');
  assert.equal(indexes.some(({ table, options }) => table === 'program_learning_outcomes' && options.name === 'uq_program_learning_outcomes_code' && options.unique), true);
  assert.equal(indexes.some(({ table, options }) => table === 'clo_plo_mappings' && options.name === 'uq_clo_plo_mapping_pair' && options.unique), true);

  const existingTables = new Set(['clo_plo_mappings', 'program_learning_outcomes']);
  await dropOutcomeMappings({
    tableExists: async (name: string) => existingTables.has(name),
    dropTable: async (name: string) => { dropped.push(name); },
  } as unknown as QueryInterface);
  assert.deepEqual(dropped, ['clo_plo_mappings', 'program_learning_outcomes']);
});

test('existing CLO list/delete endpoints remain functional and cascade mappings on deletion', async (context) => {
  const outcomes = [{ id: 101, course_id: 10, outcome: 'Explain programming basics' }];
  const mappings = [{ id: 51, clo_id: 101, plo_id: 1 }];
  context.mock.method(sequelize, 'query', async (sql) => {
    if (sql.includes('SELECT * FROM course_learning_outcomes')) return outcomes;
    if (sql.includes('SELECT id FROM course_learning_outcomes')) return [{ id: 101 }];
    if (sql.includes('DELETE FROM course_learning_outcomes')) {
      outcomes.splice(0, outcomes.length);
      mappings.splice(0, mappings.length);
      return [];
    }
    return [];
  });

  const listed = response();
  await listLearningOutcomes({ ...request({ courseId: '10' }), params: { courseId: '10' } } as Request, listed.res);
  assert.equal(listed.statusCode, 200);
  assert.deepEqual((listed.body as { data: unknown }).data, outcomes);

  const deleted = response();
  await deleteLearningOutcome({ ...request({ outcomeId: '101' }), params: { outcomeId: '101' } } as Request, deleted.res);
  assert.equal(deleted.statusCode, 200);
  assert.equal(outcomes.length, 0);
  assert.equal(mappings.length, 0);
});
