import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import '../src/shared/errors/validationMessages.js';

const say = (schema, value) => schema.safeParse(value).error.issues[0].message;

test('a field without its own message still speaks plainly', () => {
  assert.equal(say(z.number().min(1000), 3), 'Must be 1000 or more');
  assert.equal(say(z.coerce.number(), 'abc'), 'Enter a number');
  assert.equal(say(z.number(), 'abc'), 'Enter a number');
  assert.equal(say(z.number().int(), 1.5), 'Enter a whole number');
  assert.equal(say(z.number().positive(), 0), 'Must be more than 0');
  assert.equal(say(z.string().min(20), 'short'), 'Write at least 20 characters');
  assert.equal(say(z.string().min(1), ''), 'This is required');
  assert.equal(say(z.string().max(5), 'too long'), 'Use 5 characters or fewer');
  assert.equal(say(z.string(), undefined), 'This is required');
  assert.equal(say(z.email(), 'nope'), 'Enter an email such as name@example.com');
  assert.equal(say(z.enum(['a', 'b']), 'c'), 'Choose one from the list');
  assert.equal(say(z.array(z.number()).min(1), []), 'Choose at least 1');
});

test("a schema's own message wins", () => {
  assert.equal(say(z.number().min(18, 'Must be an adult'), 3), 'Must be an adult');
});
