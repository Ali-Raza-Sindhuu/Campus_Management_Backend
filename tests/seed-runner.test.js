import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { pendingSeeds } from '../src/db/seedRunner.js';

/** docs/04 rule 9 — every seed file runs once per database, also on a database that was filled before seeds were tracked. */
const FILES = ['0010-roles.js', '0310-old-demo.js', '0315-later-demo.js', '0400-new-demo.js'];

describe('tracked seeds', () => {
  test('a new database runs every file', () => {
    assert.deepEqual(pendingSeeds(FILES, new Set()), { baseline: [], pending: FILES });
  });
  test('a database filled before tracking runs only the files added later', () => {
    assert.deepEqual(pendingSeeds(FILES, new Set(), { seededBefore: true }), { baseline: FILES.slice(0, 2), pending: FILES.slice(2) });
  });
  test('a second start runs nothing, and one new file runs alone', () => {
    assert.deepEqual(pendingSeeds(FILES, new Set(FILES), { seededBefore: true }).pending, []);
    assert.deepEqual(pendingSeeds([...FILES, '0500-next.js'], new Set(FILES), { seededBefore: true }), { baseline: [], pending: ['0500-next.js'] });
  });
});
