import assert from 'node:assert/strict';
import test from 'node:test';
import { bookFrom, isIsbn } from '../src/modules/library/isbn.js';

test('LB9: only a correct ISBN is looked up', () => {
  for (const good of ['9780262033848', '9780131103627', '0131103628', '080442957X']) assert.equal(isIsbn(good), true, good);
  for (const bad of ['9780262033849', '0131103627', '12345', '', 'X131103628']) assert.equal(isIsbn(bad), false, bad);
});

test('LB9: a record becomes form fields, and one without an author is refused', () => {
  const book = bookFrom({ title: 'Effective Java', authors: [{ name: 'Joshua Bloch' }], publishers: [{ name: 'Addison-Wesley Professional' }], publish_date: 'December 27, 2017', subjects: [{ name: 'Java (Computer program language)' }, { name: 'open_syllabus_project' }], classifications: { dewey_decimal_class: ['005.13/3'] } });
  assert.deepEqual(book, { title: 'Effective Java', authors: 'Joshua Bloch', publisher: 'Addison-Wesley Professional', year: 2017, subjects: 'Java (Computer program language)', callNumber: '005.133' });
  assert.equal(bookFrom({ title: 'Discount code, 60% off', publishers: [{ name: 'Shop' }], publish_date: '2026' }), null);
  assert.equal(bookFrom(undefined), null);
});
