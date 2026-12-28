import assert from 'node:assert/strict';
import test from 'node:test';
import { offerState } from '../src/modules/hr/offers.service.js';

const offer = (over = {}) => ({ status: 'open', stage: 'offered', replyBy: '2027-01-10', ...over });

test('HR22: an offer is open up to and on its reply-by date', () => {
  assert.equal(offerState(offer(), '2027-01-09'), 'open');
  assert.equal(offerState(offer(), '2027-01-10'), 'open');
  assert.equal(offerState(offer(), '2027-01-11'), 'expired');
});

test('HR22: an older link, or an application the office moved on, is closed', () => {
  assert.equal(offerState(offer({ status: 'withdrawn' }), '2027-01-01'), 'closed');
  assert.equal(offerState(offer({ stage: 'rejected' }), '2027-01-01'), 'closed');
  assert.equal(offerState(offer({ status: 'accepted', stage: 'rejected' }), '2027-01-01'), 'closed');
});

test('HR22: a given answer stays visible after the reply date and after hiring', () => {
  assert.equal(offerState(offer({ status: 'accepted' }), '2027-02-01'), 'accepted');
  assert.equal(offerState(offer({ status: 'accepted', stage: 'hired' }), '2027-02-01'), 'accepted');
  assert.equal(offerState(offer({ status: 'declined', stage: 'rejected' }), '2027-02-01'), 'declined');
});
