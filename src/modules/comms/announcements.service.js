import { audit } from '../identity/index.js';
import { exec, fail, fromLocal, insertRow, invalid, notFound, one, rows, transaction } from '../teaching/shared.js';

/** Announcements (A-911) — docs/13 §13.1, rules AN1–AN6. A notice starts and ends by its times; nothing has to run in the background. */
const log = (actor, action, id, before, after) => audit({ userId: actor.userId, action, entityType: 'announcement', entityId: id, before, after, context: actor.context });
const STATE = "CASE WHEN a.status <> 'published' THEN a.status WHEN a.expires_at <= UTC_TIMESTAMP(3) THEN 'ended' WHEN a.publish_at > UTC_TIMESTAMP(3) THEN 'scheduled' ELSE 'live' END";
const LIVE = "a.status = 'published' AND a.publish_at <= UTC_TIMESTAMP(3) AND (a.expires_at IS NULL OR a.expires_at > UTC_TIMESTAMP(3))";

/** AN1: how many people with a login a group has now. */
export async function countAudience({ audience, departmentId = null, programId = null, batchId = null }, t) {
  const values = { departmentId, programId, batchId };
  const narrow = (column, value, key) => (value ? ` AND ${column} = :${key}` : '');
  const students = ['everyone', 'students'].includes(audience) ? (await one(`SELECT COUNT(*) AS n FROM students s JOIN programs p ON p.id = s.program_id WHERE s.status = 'active' AND s.user_id IS NOT NULL${narrow('p.department_id', departmentId, 'departmentId')}${narrow('s.program_id', programId, 'programId')}${narrow('s.batch_id', batchId, 'batchId')}`, values, t)).n : 0;
  const employees = audience !== 'students' ? (await one(`SELECT COUNT(*) AS n FROM employees e WHERE e.status IN ('active', 'on_leave') AND e.user_id IS NOT NULL${audience === 'teachers' ? ' AND e.is_faculty = 1' : ''}${narrow('e.department_id', departmentId, 'departmentId')}`, values, t)).n : 0;
  return { students: Number(students), employees: Number(employees), total: Number(students) + Number(employees) };
}

export async function options() {
  const [departments, programs, batches] = await Promise.all([
    rows('SELECT id, name FROM departments WHERE deleted_at IS NULL ORDER BY name'), rows('SELECT id, code, name, department_id FROM programs WHERE deleted_at IS NULL ORDER BY name'), rows("SELECT id, code, name, program_id FROM batches WHERE status = 'active' ORDER BY code DESC"),
  ]);
  return { departments, programs, batches };
}

const SELECT = `SELECT a.*, ${STATE} AS state, d.name AS department_name, p.code AS program_code, p.name AS program_name, b.name AS batch_name, u.full_name AS created_by_name, (SELECT COUNT(*) FROM announcement_reads r WHERE r.announcement_id = a.id) AS readers
  FROM announcements a LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN programs p ON p.id = a.program_id LEFT JOIN batches b ON b.id = a.batch_id JOIN users u ON u.id = a.created_by`;
export async function list({ q, state, page, pageSize }) {
  const where = `${q ? ' AND (a.title LIKE :q OR a.body LIKE :q)' : ''}${state ? ` AND ${STATE} = :state` : ''}`; const values = { q: `%${q}%`, state, limit: pageSize, offset: (page - 1) * pageSize };
  const [items, total] = await Promise.all([rows(`${SELECT} WHERE 1 = 1${where} ORDER BY COALESCE(a.publish_at, a.created_at) DESC, a.id DESC LIMIT :limit OFFSET :offset`, values), one(`SELECT COUNT(*) AS n FROM announcements a WHERE 1 = 1${where}`, values)]);
  return { rows: await Promise.all(items.map(async (row) => ({ ...row, readers: Number(row.readers), people: (await countAudience(row)).total }))), count: Number(total.n) };
}
export async function detail(id, t) { const row = await one(`${SELECT} WHERE a.id = :id`, { id }, t); if (!row) throw notFound('Announcement'); return { ...row, readers: Number(row.readers), people: await countAudience(row, t) }; }

/** Programme and batch belong to students; a batch must be of the chosen programme. */
async function checkAudience(input, t) {
  if (input.audience !== 'students' && (input.programId || input.batchId)) throw invalid('audience', 'Only students have a programme or a batch.');
  if (input.programId && input.departmentId && !(await one('SELECT id FROM programs WHERE id = :programId AND department_id = :departmentId', input, t))) throw invalid('programId', 'This programme is in another department.');
  if (input.batchId && !(await one(`SELECT id FROM batches WHERE id = :batchId${input.programId ? ' AND program_id = :programId' : ''}`, { batchId: input.batchId, programId: input.programId }, t))) throw invalid('batchId', 'This batch is in another programme.');
}
const moment = (value) => (value ? fromLocal(value.slice(0, 10), value.slice(11, 16)) : null);

export async function save(id, input, actor) {
  return transaction(async (t) => {
    const values = { title: input.title, body: input.body, important: input.important ? 1 : 0, audience: input.audience, departmentId: input.departmentId ?? null, programId: input.programId ?? null, batchId: input.batchId ?? null, user: actor.userId };
    if (!id) {
      await checkAudience(values, t);
      const created = await insertRow('announcements', { title: values.title, body: values.body, important: values.important, audience: values.audience, departmentId: values.departmentId, programId: values.programId, batchId: values.batchId, createdBy: actor.userId }, t);
      await log(actor, 'announcement.create', created, null, { title: input.title }); return detail(created, t);
    }
    const before = await one('SELECT * FROM announcements WHERE id = :id FOR UPDATE', { id }, t); if (!before) throw notFound('Announcement');
    if (before.status === 'withdrawn') throw fail(409, 'WITHDRAWN', 'A withdrawn announcement cannot be changed.');
    if (Number(before.version) !== Number(input.version)) throw fail(409, 'VERSION_CONFLICT', 'Someone else changed this announcement. Open it again.');
    // AN3: after it is published only the words change; the people it was sent to stay the same.
    const same = before.audience === values.audience && ['departmentId', 'programId', 'batchId'].every((key) => Number(before[key] ?? 0) === Number(values[key] ?? 0));
    if (before.status === 'published' && !same) throw invalid('audience', 'It is already published. Withdraw it and write a new one for other people.');
    if (!same) await checkAudience(values, t);
    await exec(`UPDATE announcements SET title = :title, body = :body, important = :important, audience = :audience, department_id = :departmentId, program_id = :programId, batch_id = :batchId, corrected_at = IF(status = 'published' AND publish_at <= UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), NULL), version = version + 1 WHERE id = :id`, { ...values, id }, t);
    await log(actor, 'announcement.update', id, { title: before.title, body: before.body }, { title: input.title, body: input.body }); return detail(id, t);
  });
}

/** AN2: now or at a later time, until an optional end. AN5: never to nobody. */
export async function publish(id, input, actor) {
  return transaction(async (t) => {
    const row = await one('SELECT * FROM announcements WHERE id = :id FOR UPDATE', { id }, t); if (!row) throw notFound('Announcement');
    if (row.status !== 'draft') throw fail(409, 'NOT_DRAFT', 'This announcement is already published.');
    const now = new Date(); const start = input.publishAt ? moment(input.publishAt) : null; const end = moment(input.expiresAt);
    const at = (value) => new Date(typeof value === 'string' && !value.endsWith('Z') ? `${value.replace(' ', 'T')}Z` : value);
    if (start && at(start) <= now) throw invalid('publishAt', 'Choose a time that is still to come.');
    if (end && at(end) <= (start ? at(start) : now)) throw invalid('expiresAt', 'It must end after it starts.');
    if (!(await countAudience(row, t)).total) throw fail(409, 'NOBODY', 'Nobody is in this group now. Choose other people.');
    await exec("UPDATE announcements SET status = 'published', publish_at = COALESCE(:start, UTC_TIMESTAMP(3)), expires_at = :end, published_by = :user, version = version + 1 WHERE id = :id", { id, start, end, user: actor.userId }, t);
    await log(actor, 'announcement.publish', id, null, { publishAt: input.publishAt ?? 'now', expiresAt: input.expiresAt ?? null }); return detail(id, t);
  });
}
export async function withdraw(id, reason, actor) {
  if (!(await exec("UPDATE announcements SET status = 'withdrawn', withdrawn_reason = :reason, version = version + 1 WHERE id = :id AND status = 'published'", { id, reason }))) throw fail(409, 'NOT_PUBLISHED', 'Only a published announcement can be withdrawn.');
  await log(actor, 'announcement.withdraw', id, null, { reason }); return detail(id);
}
export async function remove(id, actor) {
  if (!(await exec("DELETE FROM announcements WHERE id = :id AND status = 'draft'", { id }))) throw fail(409, 'NOT_DRAFT', 'Only a draft can be deleted. Withdraw a published announcement.');
  await log(actor, 'announcement.delete', id); return { id };
}

/* ── The reader ───────────────────────────────────────────────── */
async function reader(userId) {
  const [student, employee] = await Promise.all([
    one("SELECT s.program_id, s.batch_id, p.department_id FROM students s JOIN programs p ON p.id = s.program_id WHERE s.user_id = :userId AND s.status = 'active'", { userId }),
    one("SELECT department_id, is_faculty FROM employees WHERE user_id = :userId AND status IN ('active', 'on_leave')", { userId }),
  ]);
  return { userId, student: student ? 1 : 0, employee: employee ? 1 : 0, teacher: employee?.isFaculty ? 1 : 0, programId: student?.programId ?? 0, batchId: student?.batchId ?? 0, studentDepartment: student?.departmentId ?? 0, employeeDepartment: employee?.departmentId ?? 0 };
}
const MINE = `((a.audience = 'everyone' AND a.department_id IS NULL)
  OR (:student = 1 AND a.audience IN ('everyone', 'students') AND (a.department_id IS NULL OR a.department_id = :studentDepartment) AND (a.program_id IS NULL OR a.program_id = :programId) AND (a.batch_id IS NULL OR a.batch_id = :batchId))
  OR (:employee = 1 AND (a.audience IN ('everyone', 'employees') OR (a.audience = 'teachers' AND :teacher = 1)) AND (a.department_id IS NULL OR a.department_id = :employeeDepartment)))`;
export async function feed(userId) {
  const items = await rows(`SELECT a.id, a.title, a.body, a.important, a.publish_at, a.corrected_at, d.name AS department_name, r.read_at FROM announcements a LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN announcement_reads r ON r.announcement_id = a.id AND r.user_id = :userId WHERE ${LIVE} AND ${MINE} ORDER BY a.publish_at DESC, a.id DESC LIMIT 100`, await reader(userId));
  return { items: items.map((row) => ({ ...row, important: Boolean(row.important) })), unread: items.filter((row) => !row.readAt).length };
}
/** AN4: one mark for each person, only on what they can see. Without an id everything is marked. */
export async function markRead(userId, id = null) {
  await exec(`INSERT IGNORE INTO announcement_reads (announcement_id, user_id) SELECT a.id, :userId FROM announcements a WHERE ${LIVE} AND ${MINE}${id ? ' AND a.id = :id' : ''}`, { ...(await reader(userId)), id }); return feed(userId);
}
