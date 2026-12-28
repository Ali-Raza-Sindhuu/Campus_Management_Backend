import assert from 'node:assert/strict';
import test from 'node:test';
import { billable } from '../src/modules/finance/purchasing.service.js';

test('F27: only goods that arrived, with their share of the tax, can be billed', () => {
  const order = { subtotal: 100_000, total: 101_600 };
  assert.equal(billable({ ...order, receivedValue: 0, billed: 0 }), 0);
  assert.equal(billable({ ...order, receivedValue: 45_000, billed: 0 }), 45_720);
  assert.equal(billable({ ...order, receivedValue: 100_000, billed: 45_720 }), 55_880);
  assert.equal(billable({ ...order, receivedValue: 100_000, billed: 101_600 }), 0);
  assert.equal(billable({ ...order, receivedValue: 10_000, billed: 45_720 }), 0);
});
