import assert from 'node:assert/strict';
import test from 'node:test';
import { groupExamAccommodationFlags } from '../results/services/examAccommodationPolicy.js';

test('exam accommodation flags are grouped by student without leaking across seats', () => {
  const flags = groupExamAccommodationFlags([
    { studentUserId: 12, accommodationType: 'EXTRA_TIME', details: '25 percent' },
    { studentUserId: 12, accommodationType: 'ACCESSIBLE_SEATING', details: null },
    { studentUserId: 13, accommodationType: 'OTHER', details: 'Quiet room' },
  ]);
  assert.deepEqual(flags.get(12), [
    { type: 'EXTRA_TIME', details: '25 percent' },
    { type: 'ACCESSIBLE_SEATING', details: null },
  ]);
  assert.deepEqual(flags.get(13), [{ type: 'OTHER', details: 'Quiet room' }]);
});
