import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { app } from '../src/app.js';
import { connectDatabase, sequelize } from '../src/db/connection.js';
import { publicId } from '../src/modules/identity/crypto.js';
import { fromHtml, toHtml } from '../src/modules/content/richText.js';

/** Website rules WB1–WB8 (docs/13 §13.0) through the admin and public API. Own rows only; removed afterwards. */
const suffix = Date.now().toString(36).slice(-5);
const w = { users: [], posts: [], pages: [], faqs: [], banners: [], media: [] };
let server; let base;
const query = (sql, replacements, type = QueryTypes.SELECT) => sequelize.query(sql, { replacements, type });
const insert = async (sql, replacements) => (await query(sql, replacements, QueryTypes.INSERT))[0];
async function call(path, { method = 'GET', body, as = 'editor', form } = {}) {
  const response = await fetch(`${base}/admin/website${path}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: w[as] }, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const json = await response.json();
  return { status: response.status, code: json.code, data: json.data, errors: json.errors, message: json.message };
}
const post = (path, body = {}, as) => call(path, { method: 'POST', body, as });
const put = (path, body, as) => call(path, { method: 'PUT', body, as });
const site = async (path) => { const response = await fetch(`${base}/public${path}`); return { status: response.status, data: (await response.json()).data }; };
async function person(key, role) {
  const username = `t_web_${key}_${suffix}`; const token = randomBytes(32).toString('base64url');
  const id = await insert("INSERT INTO users (public_id, username, email, full_name, password_hash, must_change_password, status) VALUES (:p, :username, :email, 'Web Test', '!test', 0, 'active')", { p: publicId(), username, email: `${username}@test.local` });
  w.users.push(id);
  if (role) await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role }, QueryTypes.INSERT);
  await query("INSERT INTO auth_sessions (realm, subject_id, token_hash, portal, expires_at) VALUES ('member', :id, :hash, 'admin', DATE_ADD(NOW(3), INTERVAL 1 HOUR))", { id, hash: createHash('sha256').update(token).digest('hex') }, QueryTypes.INSERT);
  w[key] = `cms_session=${token}`;
  return id;
}

before(async () => {
  await connectDatabase();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  await person('editor', 'CONTENT_EDITOR');
  const writer = await person('writer');
  w.role = await insert("INSERT INTO roles (code, name, is_system, status) VALUES (:code, 'Web writer test', 0, 'active')", { code: `T_WEB_${suffix}` });
  await query("INSERT INTO role_permissions (role_id, permission_id) SELECT :role, id FROM permissions WHERE code IN ('content.posts.view','content.posts.create','content.posts.update')", { role: w.role }, QueryTypes.INSERT);
  await query("INSERT INTO user_roles (user_id, role_id, scope_type, scope_id) VALUES (:id, :role, 'global', 0)", { id: writer, role: w.role }, QueryTypes.INSERT);
});
after(async () => {
  const remove = (sql, values) => query(sql, values, QueryTypes.DELETE);
  for (const [table, ids] of [['posts', w.posts], ['cms_pages', w.pages], ['faqs', w.faqs], ['banners', w.banners]]) if (ids.length) await remove(`DELETE FROM ${table} WHERE id IN (:ids)`, { ids });
  for (const id of w.media) await call(`/media/${id}`, { method: 'DELETE' });
  await remove('DELETE FROM contact_messages WHERE email = :email', { email: `visitor-${suffix}@test.local` });
  await remove('DELETE FROM audit_logs WHERE actor_user_id IN (:ids)', { ids: w.users }); await remove("DELETE FROM auth_sessions WHERE realm = 'member' AND subject_id IN (:ids)", { ids: w.users });
  await remove('DELETE FROM user_roles WHERE user_id IN (:ids)', { ids: w.users }); await remove('DELETE FROM role_permissions WHERE role_id = :id', { id: w.role }); await remove('DELETE FROM roles WHERE id = :id', { id: w.role }); await remove('DELETE FROM users WHERE id IN (:ids)', { ids: w.users });
  server.close();
  await sequelize.close();
});
const news = (extra) => ({ postType: 'news', title: `Test news ${suffix}`, excerpt: 'Short', bodySource: 'Hello **there**', publish: 'draft', ...extra });

describe('Website', { concurrency: false }, () => {
  test('WB3 text becomes safe HTML; typed HTML and bad links stay text', () => {
    assert.equal(toHtml('## Title\n\nOne **two** *three*\nfour'), '<h2>Title</h2>\n<p>One <strong>two</strong> <em>three</em><br>four</p>');
    assert.equal(toHtml('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
    const bad = toHtml('<script>alert(1)</script> [x](javascript:alert(1)) [y](https://a.b/"onclick=x) ![z](javascript:x)\n\n![p](data:text/html,x)\n\n<img src=x onerror=alert(1)>');
    assert.ok(!/<script|<img|href="javascript|onclick="|<a /.test(bad), bad);
    assert.ok(toHtml('[Fees](/admissions?a=1&b=2)').includes('href="/admissions?a=1&amp;b=2"'));
    assert.equal(toHtml(fromHtml('<p>A &amp; B</p><h2>C</h2><ul><li>d</li></ul>')), '<p>A &amp; B</p>\n<h2>C</h2>\n<ul><li>d</li></ul>');
  });

  test('WB1, WB2 a draft is private; publishing needs the right; a live address stays', async () => {
    const draft = await post('/posts', news());
    assert.equal(draft.status, 200); w.posts.push(draft.data.id);
    const { slug } = draft.data;
    assert.equal((await site(`/posts/${slug}`)).status, 404);
    assert.equal((await put(`/posts/${draft.data.id}`, news({ publish: 'now', version: 1 }), 'writer')).status, 403);
    assert.equal((await put(`/posts/${draft.data.id}`, news({ excerpt: 'By a writer', version: 1 }), 'writer')).status, 200);
    const live = await put(`/posts/${draft.data.id}`, news({ publish: 'now', version: 2 }));
    assert.equal(live.data.state, 'live');
    assert.equal((await site(`/posts/${slug}`)).data.bodyHtml, '<p>Hello <strong>there</strong></p>');
    assert.equal((await put(`/posts/${draft.data.id}`, news({ publish: 'now', slug: `other-${suffix}`, version: 3 }))).data.slug, slug);
    assert.equal((await put(`/posts/${draft.data.id}`, news({ publish: 'draft', version: 4 }), 'writer')).status, 403);
    assert.equal((await post('/posts', news({ slug }))).status, 422);
    assert.equal((await put(`/posts/${draft.data.id}`, news({ version: 1 }))).code, 'VERSION_CONFLICT');
    const later = await post('/posts', news({ title: `Later ${suffix} news`, publish: new Date(Date.now() + 86_400_000).toISOString() }));
    w.posts.push(later.data.id);
    assert.equal(later.data.state, 'scheduled');
    assert.equal((await site(`/posts/${later.data.slug}`)).status, 404);
  });

  test('WB5 an event has a start, a place, and ends after it starts', async () => {
    const event = { ...news(), postType: 'event', title: `Test event ${suffix}`, eventStartsAt: '2027-05-01T05:00:00Z', venueText: 'Main lawn' };
    assert.equal((await post('/posts', { ...event, eventStartsAt: '' })).status, 422);
    assert.equal((await post('/posts', { ...event, venueText: '' })).status, 422);
    assert.equal((await post('/posts', { ...event, eventEndsAt: '2027-05-01T04:00:00Z' })).status, 422);
    const saved = await post('/posts', event); w.posts.push(saved.data.id);
    assert.equal(new Date(saved.data.eventStartsAt).toISOString(), '2027-05-01T05:00:00.000Z');
  });

  test('WB4 page edits stay in the draft until published; an earlier version comes back', async () => {
    const made = await post('/pages', { title: `Test page ${suffix}` });
    const { id, slug } = made.data; w.pages.push(id);
    const content = (text) => ({ title: `Test page ${suffix}`, sections: [{ type: 'text', title: 'Part', text }] });
    assert.equal((await post(`/pages/${id}/publish`, { version: 1 })).code, 'INVALID_STATE');
    assert.equal((await put(`/pages/${id}`, { version: 1, ...content('x'), sections: [{ type: 'html', html: '<b>' }] })).status, 422);
    assert.equal((await put(`/pages/${id}`, { version: 1, ...content('First') })).status, 200);
    assert.equal((await site(`/pages/${slug}`)).status, 404);
    await post(`/pages/${id}/publish`, { version: 2 });
    await put(`/pages/${id}`, { version: 3, ...content('Second') });
    assert.equal((await site(`/pages/${slug}`)).data.sections[0].text, 'First');
    const second = await post(`/pages/${id}/publish`, { version: 4 });
    assert.equal((await site(`/pages/${slug}`)).data.sections[0].text, 'Second');
    assert.equal(second.data.versions.length, 2);
    const back = await post(`/pages/${id}/restore`, { version: 5, versionId: second.data.versions[1].id });
    assert.equal(back.data.content.sections[0].text, 'First');
    assert.equal((await site(`/pages/${slug}`)).data.sections[0].text, 'Second');
    assert.equal((await post(`/pages/${id}/discard`, { version: 6 })).data.hasDraft, false);
    assert.equal((await post(`/pages/${id}/unpublish`, { version: 7 })).status, 200);
    assert.equal((await site(`/pages/${slug}`)).status, 404);
    const fixed = (await call('/pages')).data.find((page) => page.slug === 'privacy');
    assert.equal((await call(`/pages/${fixed.id}`, { method: 'DELETE' })).code, 'IN_USE');
  });

  test('WB6 lists keep their order; a banner button needs text and link; hidden questions stay private', async () => {
    const banner = { title: 'Test', imageUrl: '/media/site/campus-lawn.jpg', ctaLabel: 'Go' };
    assert.equal((await post('/banners', banner)).status, 422);
    assert.equal((await post('/banners', { ...banner, ctaUrl: 'javascript:alert(1)' })).status, 422);
    const question = `Is this a test ${suffix}?`;
    const list = (await post('/faqs', { category: 'Admissions', question, answer: 'Yes, it is.', isPublic: false })).data;
    w.faqs.push(list.at(-1).id);
    assert.ok(!(await site('/faqs')).data.some((row) => row.question === question));
    const ids = list.map((row) => Number(row.id));
    const moved = (await put('/faqs/order', { ids: [ids.at(-1), ...ids.slice(0, -1)] })).data;
    assert.equal(moved[0].question, question);
    assert.equal((await put('/faqs/order', { ids: ids.slice(1) })).code, 'VERSION_CONFLICT');
    await put('/faqs/order', { ids });
  });

  test('WB7 only real pictures; one copy; a photo in use is not deleted', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(40)]);
    const upload = async (bytes, name) => { const form = new FormData(); form.append('file', new Blob([bytes]), name); form.append('title', `Photo ${suffix}`); return call('/media', { method: 'POST', form }); };
    assert.equal((await upload(Buffer.from('<svg onload=alert(1)>'), 'x.png')).status, 422);
    const photo = (await upload(png, 'photo.png')).data; w.media.push(photo.id);
    assert.equal((await upload(png, 'again.png')).data.id, photo.id);
    const [{ id, version }] = await query('SELECT id, version FROM posts WHERE id = :id', { id: w.posts[0] });
    await put(`/posts/${id}`, news({ publish: 'now', version, coverImageUrl: photo.url }));
    assert.equal((await call(`/media/${photo.id}`, { method: 'DELETE' })).code, 'IN_USE');
    await put(`/posts/${id}`, news({ publish: 'now', version: version + 1 }));
    assert.equal((await call(`/media/${photo.id}`, { method: 'DELETE' })).status, 200); w.media = [];
  });

  test('WB8 a visitor message is read, answered, archived, and only then deleted', async () => {
    const id = await insert("INSERT INTO contact_messages (name, email, subject, message, status) VALUES ('Visitor', :email, 'Question', 'Is the campus open on Sunday?', 'new')", { email: `visitor-${suffix}@test.local` });
    assert.equal((await call(`/messages/${id}`, { method: 'DELETE' })).code, 'INVALID_STATE');
    assert.equal((await put(`/messages/${id}`, { status: 'replied', note: 'Answered by email' })).status, 200);
    const row = (await call(`/messages?q=visitor-${suffix}`)).data.rows[0];
    assert.deepEqual([row.status, row.note, row.handledByName], ['replied', 'Answered by email', 'Web Test']);
    await put(`/messages/${id}`, { status: 'archived' });
    assert.equal((await call(`/messages?q=visitor-${suffix}`)).data.rows.length, 0);
    assert.equal((await call(`/messages/${id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await call('/pages', { as: 'writer' })).status, 403);
  });
});
