import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURRICULUM_VERSION_STATUSES,
  canTransitionCurriculumVersion,
  assertCurriculumVersionTransition,
  isUsableCurriculumVersionStatus,
  curriculumVersionOfferingRank,
} from '../constants/curriculumLifecycle.js';
import { up as migrateCurriculumLifecycle } from '../../../../db/migrations/345-curriculum-canonical-lifecycle.js';

test('curriculum lifecycle happy path persists through the canonical statuses', () => {
  const steps = ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'PUBLISHED'] as const;
  for (let index = 0; index < steps.length - 1; index += 1) {
    assert.equal(canTransitionCurriculumVersion(steps[index], steps[index + 1]), true);
  }
  assert.deepEqual(
    CURRICULUM_VERSION_STATUSES,
    ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'PUBLISHED', 'SUPERSEDED', 'ARCHIVED'],
  );
});

test('retiring a published curriculum produces SUPERSEDED', () => {
  assert.equal(canTransitionCurriculumVersion('PUBLISHED', 'SUPERSEDED'), true);
  assert.doesNotThrow(() => assertCurriculumVersionTransition('PUBLISHED', 'SUPERSEDED'));
});

test('archived is terminal and cannot be returned to draft', () => {
  assert.equal(canTransitionCurriculumVersion('ARCHIVED', 'DRAFT'), false);
  assert.throws(
    () => assertCurriculumVersionTransition('ARCHIVED', 'DRAFT'),
    /Invalid curriculum version transition/,
  );
});

test('illegal curriculum lifecycle jumps are rejected', () => {
  assert.equal(canTransitionCurriculumVersion('DRAFT', 'PUBLISHED'), false);
  assert.equal(canTransitionCurriculumVersion('ARCHIVED', 'DRAFT'), false);
  assert.throws(
    () => assertCurriculumVersionTransition('DRAFT', 'PUBLISHED'),
    /Invalid curriculum version transition/,
  );
});

test('batch creation accepts PUBLISHED and APPROVED but rejects SUPERSEDED and ARCHIVED', () => {
  assert.equal(isUsableCurriculumVersionStatus('PUBLISHED'), true);
  assert.equal(isUsableCurriculumVersionStatus('APPROVED'), true);
  assert.equal(isUsableCurriculumVersionStatus('SUPERSEDED'), false);
  assert.equal(isUsableCurriculumVersionStatus('ARCHIVED'), false);
});

test('generate-from-curriculum prefers PUBLISHED over APPROVED and rejects retired statuses', () => {
  assert.equal(curriculumVersionOfferingRank('PUBLISHED'), 0);
  assert.equal(curriculumVersionOfferingRank('APPROVED'), 1);
  assert.equal(curriculumVersionOfferingRank('SUPERSEDED'), 2);
  assert.equal(curriculumVersionOfferingRank('ARCHIVED'), 2);
});

test('migration 345 backfills ACTIVE and RETIRED rows before tightening the enum', async () => {
  const calls: Array<{ sql: string; replacements?: unknown }> = [];
  const rows = [
    { id: 1, status: 'ACTIVE' },
    { id: 2, status: 'RETIRED' },
  ];
  const queryInterface = {
    sequelize: {
      query: async (sql: string) => {
        calls.push({ sql });
        if (sql.includes("status = 'PUBLISHED' WHERE status = 'ACTIVE'")) {
          for (const row of rows) if (row.status === 'ACTIVE') row.status = 'PUBLISHED';
        }
        if (sql.includes("status = 'SUPERSEDED' WHERE status = 'RETIRED'")) {
          for (const row of rows) if (row.status === 'RETIRED') row.status = 'SUPERSEDED';
        }
        return [];
      },
    },
    changeColumn: async (_table: string, _column: string, definition: unknown) => {
      calls.push({ sql: `CHANGE_COLUMN:${JSON.stringify(definition)}` });
    },
  };

  await migrateCurriculumLifecycle(queryInterface as never);

  assert.ok(calls.some((call) => call.sql.includes("status = 'PUBLISHED' WHERE status = 'ACTIVE'")));
  assert.ok(calls.some((call) => call.sql.includes("status = 'SUPERSEDED' WHERE status = 'RETIRED'")));
  assert.ok(calls.some((call) => call.sql.startsWith('CHANGE_COLUMN')));
  assert.deepEqual(rows.map((row) => row.status), ['PUBLISHED', 'SUPERSEDED']);
});
