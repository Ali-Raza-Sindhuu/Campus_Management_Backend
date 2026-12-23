import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config/env.js';
import { json } from '../../shared/db/query.js';
import { imageExtension } from '../../shared/files/storage.js';
import { audit } from '../identity/index.js';
import { exec, fail, insertRow, invalid, notFound, one, rows, transaction } from '../teaching/shared.js';
import { fromHtml, toHtml } from './richText.js';

/** Website admin (A-901 … A-904) — docs/13 §13.0, rules WB1–WB8. */
const N = ['n', 'version', 'sizeBytes', 'uses', 'versions'];
const all = (sql, values = {}, t) => rows(sql, values, t, N);
const get = (sql, values = {}, t) => one(sql, values, t, N);
const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
const log = (actor, action, entityType, entityId, change) => audit({ userId: actor.userId, action, entityType, entityId, ...change, context: actor.context });
const snake = (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const setters = (row) => Object.keys(row).map((key) => `${snake(key)} = :${key}`).join(', ');
export const slugify = (text) => text.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 110).replace(/-+$/, '');
const utc = (value) => (value ? new Date(value).toISOString().slice(0, 23).replace('T', ' ') : null);
const stale = () => fail(409, 'VERSION_CONFLICT', 'Someone else changed this. Reload and try again.');

/** Pages the website links to at a fixed address. Their slug stays and they are never deleted. */
export const FIXED_PAGES = { history: '/about', 'campus-life': '/campus/life', research: '/research', hostel: '/campus/hostel', transport: '/campus/transport', 'international-students': '/admissions/international', privacy: '/privacy', terms: '/terms', 'image-credits': '/image-credits' };
const pagePath = (slug) => FIXED_PAGES[slug] ?? `/pages/${slug}`;

/* ── A-901 Pages (WB1, WB2, WB4) ─────────────────────────────────────────── */

const contentOf = (page) => ({ title: page.title, subtitle: page.subtitle ?? '', heroImageUrl: page.heroImageUrl ?? '', seoTitle: page.seoTitle ?? '', seoDescription: page.seoDescription ?? '', sections: json(page.sections, []) });
export async function listPages() {
  const list = await all("SELECT p.id, p.slug, p.title, p.hero_image_url, p.status, p.published_at, p.updated_at, p.draft_at, p.draft IS NOT NULL AS n, u.full_name AS draft_by_name, JSON_LENGTH(p.sections) AS versions FROM cms_pages p LEFT JOIN users u ON u.id = p.draft_by ORDER BY p.title");
  return list.map(({ n, versions, ...page }) => ({ ...page, hasDraft: Boolean(n), blocks: versions ?? 0, path: pagePath(page.slug), isFixed: page.slug in FIXED_PAGES }));
}
export async function pageDetail(id) {
  const page = await get('SELECT p.*, u.full_name AS draft_by_name FROM cms_pages p LEFT JOIN users u ON u.id = p.draft_by WHERE p.id = :id', { id });
  if (!page) throw notFound('Page');
  const versions = await all('SELECT v.id, v.published_at, u.full_name AS published_by_name FROM cms_page_versions v LEFT JOIN users u ON u.id = v.published_by WHERE v.page_id = :id ORDER BY v.id DESC LIMIT 20', { id });
  const live = contentOf(page); const draft = json(page.draft, null);
  return { id: page.id, slug: page.slug, path: pagePath(page.slug), isFixed: page.slug in FIXED_PAGES, status: page.status, version: page.version, publishedAt: page.publishedAt, draftAt: page.draftAt, draftByName: page.draftByName, hasDraft: Boolean(draft), live, content: draft ?? live, versions };
}
export async function createPage({ title, slug: wanted }, actor) {
  const slug = wanted || slugify(title);
  if (!slug) throw invalid('slug', 'Write an address with letters or digits.');
  if (await get('SELECT id FROM cms_pages WHERE slug = :slug', { slug })) throw invalid('slug', 'Another page uses this address.');
  const id = await insertRow('cms_pages', { slug, title, sections: '[]', status: 'draft', draft: JSON.stringify({ title, subtitle: '', heroImageUrl: '', seoTitle: '', seoDescription: '', sections: [] }), draftAt: utc(new Date()), draftBy: actor.userId });
  await log(actor, 'create', 'cms_page', id, { after: { title, slug } });
  return pageDetail(id);
}
/** WB4 — edits go to the draft. The public page changes only when it is published. */
export async function saveDraft(id, { version, ...content }, actor) {
  await transaction(async (t) => {
    const page = await get('SELECT id, version FROM cms_pages WHERE id = :id FOR UPDATE', { id }, t);
    if (!page) throw notFound('Page');
    if (page.version !== version) throw stale();
    await exec('UPDATE cms_pages SET draft = :draft, draft_at = UTC_TIMESTAMP(3), draft_by = :user, version = version + 1 WHERE id = :id', { draft: JSON.stringify(content), user: actor.userId, id }, t);
  });
  await log(actor, 'update', 'cms_page', id, { after: { draft: content.title, blocks: content.sections.length } });
  return pageDetail(id);
}
export async function publishPage(id, version, actor) {
  await transaction(async (t) => {
    const page = await get('SELECT * FROM cms_pages WHERE id = :id FOR UPDATE', { id }, t);
    if (!page) throw notFound('Page');
    if (page.version !== version) throw stale();
    const content = json(page.draft, null) ?? contentOf(page);
    if (!content.sections.length) throw fail(409, 'INVALID_STATE', 'Add at least one block before publishing.');
    // The first publish after this feature keeps the page that was live before it, so it can be brought back.
    if (page.status === 'published' && !await get('SELECT id FROM cms_page_versions WHERE page_id = :id LIMIT 1', { id }, t)) await insertRow('cms_page_versions', { pageId: id, content: JSON.stringify(contentOf(page)), publishedBy: null, publishedAt: utc(page.publishedAt ?? page.updatedAt) }, t);
    await exec("UPDATE cms_pages SET title = :title, subtitle = :subtitle, hero_image_url = :hero, seo_title = :seoTitle, seo_description = :seoDescription, sections = :sections, draft = NULL, draft_at = NULL, draft_by = NULL, status = 'published', published_at = UTC_TIMESTAMP(3), version = version + 1 WHERE id = :id",
      { title: content.title, subtitle: content.subtitle || null, hero: content.heroImageUrl || null, seoTitle: content.seoTitle || null, seoDescription: content.seoDescription || null, sections: JSON.stringify(content.sections), id }, t);
    await insertRow('cms_page_versions', { pageId: id, content: JSON.stringify(content), publishedBy: actor.userId }, t);
  });
  await log(actor, 'publish', 'cms_page', id, {});
  return pageDetail(id);
}
/** `discard` drops the draft, `unpublish` takes the page off the website, `restore` puts an earlier version in the draft. */
export async function pageAction(id, { action, version, versionId }, actor) {
  await transaction(async (t) => {
    const page = await get('SELECT id, slug, version, status FROM cms_pages WHERE id = :id FOR UPDATE', { id }, t);
    if (!page) throw notFound('Page');
    if (page.version !== version) throw stale();
    if (action === 'unpublish') {
      if (page.slug in FIXED_PAGES) throw fail(409, 'IN_USE', 'The website menu links to this page, so it stays online.');
      await exec("UPDATE cms_pages SET status = 'draft', version = version + 1 WHERE id = :id", { id }, t);
    } else if (action === 'discard') {
      if (page.status !== 'published') throw fail(409, 'INVALID_STATE', 'This page was never published. Delete it instead.');
      await exec('UPDATE cms_pages SET draft = NULL, draft_at = NULL, draft_by = NULL, version = version + 1 WHERE id = :id', { id }, t);
    } else {
      const old = await get('SELECT content FROM cms_page_versions WHERE id = :versionId AND page_id = :id', { versionId: versionId ?? 0, id }, t);
      if (!old) throw notFound('Version');
      await exec('UPDATE cms_pages SET draft = :draft, draft_at = UTC_TIMESTAMP(3), draft_by = :user, version = version + 1 WHERE id = :id', { draft: JSON.stringify(json(old.content, {})), user: actor.userId, id }, t);
    }
  });
  await log(actor, action, 'cms_page', id, versionId ? { after: { versionId } } : {});
  return pageDetail(id);
}
export async function deletePage(id, actor) {
  const page = await get('SELECT id, slug, title FROM cms_pages WHERE id = :id', { id });
  if (!page) throw notFound('Page');
  if (page.slug in FIXED_PAGES) throw fail(409, 'IN_USE', 'The website menu links to this page, so it cannot be deleted.');
  await exec('DELETE FROM cms_pages WHERE id = :id', { id });
  await log(actor, 'delete', 'cms_page', id, { before: page });
}

/* ── A-902 News, notices and events (WB1–WB3, WB5) ───────────────────────── */

const POST_STATE = "CASE WHEN p.status <> 'published' THEN 'draft' WHEN p.published_at > UTC_TIMESTAMP(3) THEN 'scheduled' ELSE 'live' END";
export async function listPosts({ q, type, state, page, pageSize }) {
  const where = ['1 = 1'];
  if (type) where.push('p.post_type = :type');
  if (state) where.push(`${POST_STATE} = :state`);
  if (q) where.push('(p.title LIKE :q OR p.excerpt LIKE :q)');
  const values = { type, state, q: q ? like(q) : null, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, { n }, counts] = await Promise.all([
    all(`SELECT p.id, p.slug, p.post_type, p.title, p.excerpt, p.cover_image_url, p.event_starts_at, p.event_ends_at, p.venue_text, p.published_at, p.updated_at, ${POST_STATE} AS state FROM posts p WHERE ${where.join(' AND ')}
      ORDER BY FIELD(${POST_STATE}, 'draft', 'scheduled', 'live'), COALESCE(p.event_starts_at, p.published_at, p.created_at) DESC, p.id DESC LIMIT :limit OFFSET :offset`, values),
    get(`SELECT COUNT(*) AS n FROM posts p WHERE ${where.join(' AND ')}`, values),
    all('SELECT post_type, COUNT(*) AS n FROM posts GROUP BY post_type'),
  ]);
  return { rows: list, count: n, summary: Object.fromEntries(counts.map((row) => [row.postType, row.n])) };
}
export async function postDetail(id) {
  const post = await get(`SELECT p.*, ${POST_STATE} AS state, r.code AS venue_room_code FROM posts p LEFT JOIN rooms r ON r.id = p.venue_room_id WHERE p.id = :id`, { id });
  if (!post) throw notFound('Post');
  return { ...post, bodySource: post.bodySource ?? fromHtml(post.bodyHtml) };
}
/** `publish`: 'draft' keeps it private; 'now' or a time makes it public then. */
export async function savePost(id, { version, publish, slug: wanted, ...input }, actor, mayPublish) {
  if (input.postType === 'event') {
    if (!input.eventStartsAt) throw invalid('eventStartsAt', 'Choose when it starts.');
    if (input.eventEndsAt && new Date(input.eventEndsAt) <= new Date(input.eventStartsAt)) throw invalid('eventEndsAt', 'The end must be after the start.');
    if (!input.venueText && !input.venueRoomId) throw invalid('venueText', 'Write where it takes place.');
  }
  const saved = await transaction(async (t) => {
    const before = id ? await get('SELECT id, slug, status, published_at, version FROM posts WHERE id = :id FOR UPDATE', { id }, t) : null;
    if (id && !before) throw notFound('Post');
    if (before && before.version !== version) throw stale();
    const wasPublished = before?.status === 'published';
    if ((publish !== 'draft' || wasPublished) && !mayPublish) throw fail(403, 'FORBIDDEN', 'You can save drafts. Ask someone with publishing rights to put it online.');
    const wasLive = wasPublished && new Date(before.publishedAt) <= new Date();
    // WB1 — people may have shared the address of a post that was online, so it stays.
    const slug = wasLive ? before.slug : wanted || before?.slug || slugify(input.title);
    if (!slug) throw invalid('slug', 'Write an address with letters or digits.');
    if (await get('SELECT id FROM posts WHERE slug = :slug AND id <> :id', { slug, id: id ?? 0 }, t)) throw invalid('slug', 'Another post uses this address.');
    const event = input.postType === 'event';
    const room = event && input.venueRoomId ? await get('SELECT code, name FROM rooms WHERE id = :id AND deleted_at IS NULL', { id: input.venueRoomId }, t) : null;
    const row = {
      slug, postType: input.postType, title: input.title, excerpt: input.excerpt || null, bodySource: input.bodySource || null, bodyHtml: toHtml(input.bodySource), coverImageUrl: input.coverImageUrl || null,
      eventStartsAt: event ? utc(input.eventStartsAt) : null, eventEndsAt: event ? utc(input.eventEndsAt) : null, venueRoomId: room ? input.venueRoomId : null, venueText: event ? input.venueText || (room ? room.name ?? room.code : null) : null,
      status: publish === 'draft' ? 'draft' : 'published', publishedAt: publish === 'draft' ? null : publish === 'now' ? (wasLive ? utc(before.publishedAt) : utc(new Date(Date.now() - 1000))) : utc(publish), // one second back: the database clock may be a little behind
    };
    if (!id) return insertRow('posts', { ...row, audience: 'public' }, t);
    await exec(`UPDATE posts SET ${setters(row)}, version = version + 1 WHERE id = :id`, { ...row, id }, t);
    return id;
  });
  await log(actor, id ? 'update' : 'create', 'post', saved, { after: { title: input.title, type: input.postType, publish } });
  return postDetail(saved);
}
export async function deletePost(id, actor) {
  const post = await get('SELECT id, title, slug, post_type FROM posts WHERE id = :id', { id });
  if (!post) throw notFound('Post');
  await exec('DELETE FROM posts WHERE id = :id', { id });
  await log(actor, 'delete', 'post', id, { before: post });
}
export const previewText = (source) => ({ html: toHtml(source) });

/* ── A-903 Banners, FAQs, people, quotes (WB6) ───────────────────────────── */

/** One small CRUD for four ordered lists; the fields of each come from its zod schema in the routes. */
const LISTS = { banners: ['banners', 'banner'], faqs: ['faqs', 'faq'], leadership: ['leadership_profiles', 'leadership_profile'], testimonials: ['testimonials', 'testimonial'] };
export const listItems = (kind) => all(`SELECT * FROM ${LISTS[kind][0]} ORDER BY sort_order, id`);
export async function saveItem(kind, id, input, actor) {
  const [table, entity] = LISTS[kind];
  const row = Object.fromEntries(Object.entries(input).map(([key, value]) => [key, typeof value === 'boolean' ? Number(value) : key.endsWith('At') ? utc(value) : value === undefined || value === '' ? null : value]));
  if (kind === 'banners' && input.startsAt && input.endsAt && new Date(input.endsAt) <= new Date(input.startsAt)) throw invalid('endsAt', 'The end must be after the start.');
  if (id) { if (!await get(`SELECT id FROM ${table} WHERE id = :id`, { id })) throw notFound('Item'); await exec(`UPDATE ${table} SET ${setters(row)} WHERE id = :id`, { ...row, id }); } else {
    const { n } = await get(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM ${table}`);
    id = await insertRow(table, { ...row, ...(kind === 'banners' ? { placement: 'home_hero' } : {}), sortOrder: n });
  }
  await log(actor, 'update', entity, id, { after: { title: input.title ?? input.question ?? input.name } });
  return listItems(kind);
}
export async function orderItems(kind, ids, actor) {
  const [table, entity] = LISTS[kind];
  await transaction(async (t) => {
    const known = (await all(`SELECT id FROM ${table} FOR UPDATE`, {}, t)).map((row) => Number(row.id));
    if (known.length !== ids.length || known.some((id) => !ids.includes(id))) throw stale();
    for (const [index, id] of ids.entries()) await exec(`UPDATE ${table} SET sort_order = :order WHERE id = :id`, { order: index + 1, id }, t);
  });
  await log(actor, 'update', entity, null, { after: { order: ids.join(',') } });
  return listItems(kind);
}
export async function deleteItem(kind, id, actor) {
  const [table, entity] = LISTS[kind];
  const item = await get(`SELECT * FROM ${table} WHERE id = :id`, { id });
  if (!item) throw notFound('Item');
  await exec(`DELETE FROM ${table} WHERE id = :id`, { id });
  await log(actor, 'delete', entity, id, { before: { title: item.title ?? item.question ?? item.name } });
  return listItems(kind);
}

/* ── Photo library (WB7) ─────────────────────────────────────────────────── */

const mediaRoot = () => path.resolve(config.storage.publicDirectory);
/** Photos placed by the content pack or by other modules are on disk only; they are added to the library when it is opened. */
async function syncLibrary() {
  const known = new Set((await all('SELECT url FROM media_files')).map((row) => row.url));
  for (const folder of ['site', 'site/people', 'faculties', 'library']) {
    for (const name of await readdir(path.join(mediaRoot(), folder)).catch(() => [])) {
      const url = `/media/${folder}/${name}`;
      if (known.has(url) || !/\.(jpe?g|png|webp)$/i.test(name)) continue;
      const info = await stat(path.join(mediaRoot(), folder, name));
      const title = /^[0-9a-f-]{36}\./.test(name) ? 'Uploaded photo' : name.replace(/\.\w+$/, '').replaceAll('-', ' ').replace(/^\w/, (letter) => letter.toUpperCase());
      await exec('INSERT IGNORE INTO media_files (url, title, size_bytes) VALUES (:url, :title, :size)', { url, title, size: info.size });
    }
  }
}
const USES = [
  ["SELECT id, title AS label FROM posts WHERE cover_image_url = :url OR INSTR(COALESCE(body_source, ''), :url)", 'Post'], ["SELECT id, title AS label FROM cms_pages WHERE hero_image_url = :url OR INSTR(sections, :url) OR INSTR(COALESCE(draft, ''), :url)", 'Page'],
  ['SELECT id, title AS label FROM banners WHERE image_url = :url', 'Banner'], ['SELECT id, name AS label FROM leadership_profiles WHERE photo_url = :url', 'Leadership'], ['SELECT id, name AS label FROM testimonials WHERE photo_url = :url', 'Quote'], ['SELECT id, name AS label FROM buildings WHERE photo_url = :url AND deleted_at IS NULL', 'Building'],
];
async function usesOf(url) {
  const found = await Promise.all(USES.map(async ([sql, kind]) => (await all(sql, { url })).map((row) => ({ kind, id: row.id, label: row.label }))));
  return found.flat();
}
export async function listMedia({ q, page, pageSize }) {
  await syncLibrary();
  const where = q ? 'WHERE title LIKE :q OR credit LIKE :q' : ''; const values = { q: q ? like(q) : null, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, { n }] = await Promise.all([all(`SELECT id, url, title, credit, size_bytes, uploaded_by, created_at FROM media_files ${where} ORDER BY uploaded_by IS NULL, id DESC LIMIT :limit OFFSET :offset`, values), get(`SELECT COUNT(*) AS n FROM media_files ${where}`, values)]);
  return { rows: list, count: n };
}
export async function mediaDetail(id) {
  const file = await get('SELECT m.id, m.url, m.title, m.credit, m.size_bytes, m.created_at, m.uploaded_by, u.full_name AS uploaded_by_name FROM media_files m LEFT JOIN users u ON u.id = m.uploaded_by WHERE m.id = :id', { id });
  if (!file) throw notFound('Photo');
  return { ...file, uses: await usesOf(file.url) };
}
export async function uploadMedia(file, { title, credit }, actor) {
  const extension = imageExtension(file?.buffer);
  if (!extension) throw invalid('file', 'Choose a JPG, PNG or WEBP photo.');
  const sha256 = createHash('sha256').update(file.buffer).digest('hex');
  const same = await get('SELECT id FROM media_files WHERE sha256 = :sha256', { sha256 });
  if (same) return mediaDetail(same.id); // the same photo is kept once
  const name = `${randomUUID()}.${extension}`;
  await mkdir(path.join(mediaRoot(), 'library'), { recursive: true });
  await writeFile(path.join(mediaRoot(), 'library', name), file.buffer, { flag: 'wx' });
  const id = await insertRow('media_files', { url: `/media/library/${name}`, title: title || file.originalname.replace(/\.\w+$/, '').slice(0, 160), credit: credit || null, sizeBytes: file.size, sha256, uploadedBy: actor.userId });
  await log(actor, 'create', 'media_file', id, { after: { title } });
  return mediaDetail(id);
}
export async function updateMedia(id, { title, credit }, actor) {
  await mediaDetail(id);
  await exec('UPDATE media_files SET title = :title, credit = :credit WHERE id = :id', { title, credit: credit || null, id });
  await log(actor, 'update', 'media_file', id, { after: { title, credit } });
  return mediaDetail(id);
}
export async function deleteMedia(id, actor) {
  const file = await mediaDetail(id);
  if (!file.uploadedBy) throw fail(409, 'INVALID_STATE', 'Only photos uploaded here can be deleted.');
  if (file.uses.length) throw fail(409, 'IN_USE', `This photo is used in ${file.uses[0].kind.toLowerCase()} "${file.uses[0].label}". Change it there first.`);
  await exec('DELETE FROM media_files WHERE id = :id', { id });
  await unlink(path.join(mediaRoot(), 'library', path.basename(file.url))).catch(() => {});
  await log(actor, 'delete', 'media_file', id, { before: { title: file.title, url: file.url } });
}

/* ── A-904 Contact messages (WB8) ────────────────────────────────────────── */

export async function listMessages({ q, status, page, pageSize }) {
  const where = [status ? 'm.status = :status' : "m.status <> 'archived'"];
  if (q) where.push('(m.name LIKE :q OR m.email LIKE :q OR m.subject LIKE :q OR m.message LIKE :q)');
  const values = { q: q ? like(q) : null, status, limit: pageSize, offset: (page - 1) * pageSize };
  const [list, { n }, counts] = await Promise.all([
    all(`SELECT m.id, m.name, m.email, m.phone, m.subject, m.message, m.status, m.note, m.created_at, m.handled_at, u.full_name AS handled_by_name FROM contact_messages m LEFT JOIN users u ON u.id = m.handled_by WHERE ${where.join(' AND ')} ORDER BY m.status = 'new' DESC, m.id DESC LIMIT :limit OFFSET :offset`, values),
    get(`SELECT COUNT(*) AS n FROM contact_messages m WHERE ${where.join(' AND ')}`, values), all('SELECT status, COUNT(*) AS n FROM contact_messages GROUP BY status'),
  ]);
  return { rows: list, count: n, summary: Object.fromEntries(counts.map((row) => [row.status, row.n])) };
}
export async function updateMessage(id, { status, note }, actor) {
  const message = await get('SELECT id, status, note FROM contact_messages WHERE id = :id', { id });
  if (!message) throw notFound('Message');
  const next = status ?? message.status;
  await exec('UPDATE contact_messages SET status = :next, note = :note, handled_by = :user, handled_at = UTC_TIMESTAMP(3) WHERE id = :id', { next, note: note === undefined ? message.note : note || null, user: actor.userId, id });
  // Opening a message marks it as read; that is not worth a line in the audit log.
  if (next !== 'read') await log(actor, 'update', 'contact_message', id, { before: { status: message.status }, after: { status: next } });
}
export async function deleteMessage(id, actor) {
  const message = await get('SELECT id, status, subject FROM contact_messages WHERE id = :id', { id });
  if (!message) throw notFound('Message');
  if (message.status !== 'archived') throw fail(409, 'INVALID_STATE', 'Archive the message first.');
  await exec('DELETE FROM contact_messages WHERE id = :id', { id });
  await log(actor, 'delete', 'contact_message', id, { before: { subject: message.subject } });
}
