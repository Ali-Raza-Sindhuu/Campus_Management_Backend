import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';
import { addDays, today } from '../src/modules/teaching/shared.js';
import { clearanceBlock } from '../src/modules/library/index.js';

/** Library rules LB1–LB8 (docs/13 §12.1). Own title, readers and users; all removed afterwards. */
const suffix = Date.now().toString(36).slice(-5);
const w = { users: [], students: [], items: [] }; let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
async function call(path, { method = 'GET', body, as = 'desk', portal = 'admin/library' } = {}) {
  const response = await fetch(`${base}/${portal}${path}`, { method, headers: { 'Content-Type': 'application/json', Cookie: w[as] }, body: body && JSON.stringify(body) });
  const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, message: json.message, paths: (json.errors ?? []).map((item) => [item.path].flat().join('.')) };
}
const post = (path, body = {}, more) => call(path, { method: 'POST', body, ...more });
const mine = (as) => ({ as, portal: 'student' });
async function login(key, portal, role) {
  const username = `t_lib_${key}_${suffix}`; const token = randomBytes(32).toString('base64url');
  const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, :name, '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local`, name: `Library ${key}` });
  w.users.push(id);
  await insert("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role }).catch(() => null);
  await insert("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, :portal, DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, portal, hash: createHash('sha256').update(token).digest('hex') });
  w[key] = `cms_session=${token}`;
  return id;
}
async function student(key) {
  const userId = await login(key, 'student', 'STUDENT'); const [like] = await query('SELECT program_id, admission_term_id FROM students ORDER BY id LIMIT 1');
  const id = await insert("INSERT INTO students (public_id, user_id, registration_no, program_id, admission_term_id, full_name, status) VALUES (:p, :userId, :no, :program, :term, :name, 'active')", { p: publicId(), userId, no: `T-LIB-${key}-${suffix}`, program: like.program_id, term: like.admission_term_id, name: `Reader ${key}` });
  w.students.push(id); w[`${key}Id`] = id;
}
const codes = async (itemId) => (await query('SELECT barcode FROM library_copies WHERE item_id = :itemId ORDER BY id', { itemId })).map((row) => row.barcode);
const title = async (copies, price = 900) => { const { status, data } = await post('/items', { itemType: 'book', title: `Test title ${suffix} ${w.items.length}`, authors: 'Test', language: 'English', price, copies }); assert.equal(status, 201); w.items.push(data.id); return { id: data.id, codes: await codes(data.id) }; };
const lend = (key, code) => post('/issue', { readerType: 'student', readerId: w[`${key}Id`], code });
const late = (code, days) => query('UPDATE library_loans l JOIN library_copies c ON c.id = l.copy_id SET l.due_on = :due, l.issued_on = :issued WHERE c.barcode = :code AND l.returned_on IS NULL', { code, due: addDays(today(), -days), issued: addDays(today(), -days - 14) }, QueryTypes.UPDATE);

before(async () => {
  await connectDatabase(); server = app.listen(0); base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await login('desk', 'admin', 'SUPER_ADMIN'); await login('other', 'admin', 'CONTENT_EDITOR');
  for (const key of ['a', 'b', 'c']) await student(key);
});
after(async () => {
  const run = (sql, ids) => (ids.length ? query(sql, { ids }, QueryTypes.RAW) : null);
  await run('DELETE FROM library_reservations WHERE item_id IN (:ids)', w.items); await run('DELETE l FROM library_loans l JOIN library_copies c ON c.id = l.copy_id WHERE c.item_id IN (:ids)', w.items);
  await run('DELETE FROM library_items WHERE id IN (:ids)', w.items); await run('DELETE FROM fines WHERE student_id IN (:ids)', w.students); await run('DELETE FROM students WHERE id IN (:ids)', w.students);
  await run('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', w.users); await run("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", w.users); await run('DELETE FROM user_roles WHERE user_id IN (:ids)', w.users); await run('DELETE FROM users WHERE id IN (:ids)', w.users);
  server.close(); await sequelize.close();
});

describe('Library rules', () => {
  test('LB1 a copy is lent once, even when two desks scan it together', async () => {
    const book = await title(1);
    const both = await Promise.all([lend('a', book.codes[0]), lend('b', book.codes[0])]);
    assert.deepEqual(both.map((row) => row.status).sort(), [201, 409]);
    const loan = both.find((row) => row.status === 201).data;
    assert.equal(loan.dueOn, addDays(today(), 14));
    assert.equal((await post('/return', { code: book.codes[0] })).status, 200);
    assert.equal((await post('/return', { code: book.codes[0] })).code, 'NOT_ON_LOAN');
    assert.equal((await lend('a', 'NO-SUCH')).status, 422);
  });
  test('LB2 limit, overdue books and unpaid fines stop a new loan', async () => {
    const book = await title(6);
    for (const code of book.codes.slice(0, 4)) assert.equal((await lend('c', code)).status, 201);
    assert.match((await lend('c', book.codes[4])).message, /limit of 4/);
    await post('/return', { code: book.codes[3] }); await late(book.codes[0], 30);
    assert.match((await lend('c', book.codes[4])).message, /overdue/);
    const back = await post('/return', { code: book.codes[0] });
    assert.equal(back.data.daysLate, 30); assert.equal(back.data.fine, 600);
    assert.match((await lend('c', book.codes[4])).message, /fines of PKR 600/);
    const [fine] = await query('SELECT fine_type, status, amount FROM fines WHERE student_id = :id', { id: w.cId });
    assert.equal(fine.fine_type, 'library'); assert.equal(Number(fine.amount), 600);
    await query("UPDATE fines SET status = 'waived' WHERE student_id = :id", { id: w.cId }, QueryTypes.UPDATE);
    assert.equal((await lend('c', book.codes[4])).status, 201);
  });
  test('LB4, LB6 a reservation stops renewal, keeps the returned copy, and passes on when it is not collected', async () => {
    const book = await title(1); const code = book.codes[0];
    assert.equal((await post('/library/reservations', { itemId: book.id }, mine('a'))).code, 'AVAILABLE');
    await lend('a', code); const [loan] = (await call('/library', mine('a'))).data.loans;
    await query('UPDATE library_loans SET due_on = :due WHERE id = :id', { id: loan.id, due: addDays(today(), 2) }, QueryTypes.UPDATE);
    assert.equal((await post(`/library/loans/${loan.id}/renew`, {}, mine('b'))).status, 404);
    assert.equal((await post(`/library/loans/${loan.id}/renew`, {}, mine('a'))).data.dueOn, addDays(today(), 14));
    for (const key of ['b', 'c']) assert.equal((await post('/library/reservations', { itemId: book.id }, mine(key))).status, 201);
    assert.equal((await post('/library/reservations', { itemId: book.id }, mine('b'))).status, 409);
    await query('UPDATE library_loans SET due_on = :due WHERE id = :id', { id: loan.id, due: addDays(today(), 2) }, QueryTypes.UPDATE);
    assert.match((await post(`/library/loans/${loan.id}/renew`, {}, mine('a'))).message, /waiting/);
    assert.equal((await post('/return', { code })).data.keptFor.name, 'Reader b');
    assert.equal((await lend('a', code)).code, 'RESERVED');
    await query("UPDATE library_reservations SET ready_until = :day WHERE item_id = :id AND status = 'ready'", { id: book.id, day: addDays(today(), -1) }, QueryTypes.UPDATE);
    const [kept] = (await call('/library', mine('c'))).data.reservations;
    assert.equal(kept.status, 'ready'); assert.equal((await call('/library', mine('b'))).data.reservations.length, 0);
    assert.equal((await lend('c', code)).status, 201);
    assert.equal((await call('/library', mine('c'))).data.reservations.length, 0);
    await post('/return', { code });
  });
  test('LB5, LB8 a lost book is charged, leaves the shelf, and blocks clearance until paid', async () => {
    const book = await title(1); const code = book.codes[0];
    await lend('b', code); assert.match(await clearanceBlock(w.bId), /1 library book/);
    assert.deepEqual((await post('/return', { code, condition: 'lost' })).paths, ['charge']);
    assert.equal((await post('/return', { code, condition: 'lost', charge: 900 })).data.fine, 900);
    assert.equal((await call(`/items/${book.id}`)).data.copies[0].status, 'lost');
    assert.match(await clearanceBlock(w.bId), /PKR 900/);
    await query("UPDATE fines SET status = 'waived' WHERE student_id = :id", { id: w.bId }, QueryTypes.UPDATE);
    assert.equal(await clearanceBlock(w.bId), null);
  });
  test('LB7 history keeps a title; copies on loan cannot be edited away', async () => {
    const book = await title(2); const { data } = await call(`/items/${book.id}`);
    await lend('a', book.codes[0]);
    assert.equal((await call(`/copies/${data.copies[0].id}`, { method: 'PATCH', body: { status: 'withdrawn' } })).status, 409);
    assert.equal((await call(`/copies/${data.copies[1].id}`, { method: 'PATCH', body: { status: 'on_loan' } })).status, 409);
    await post('/return', { code: book.codes[0] });
    assert.equal((await call(`/items/${book.id}`, { method: 'DELETE' })).code, 'IN_USE');
    const unused = await title(1);
    assert.equal((await call(`/items/${unused.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await call('/loans', { as: 'other' })).status, 403);
  });
});
