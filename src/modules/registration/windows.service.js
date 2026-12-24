import { audit } from '../identity/index.js';
import { exec, insertRow, invalid, json, notFound, one, rows } from './shared.js';

/** Registration windows — docs/13 RG1. */

const COMPUTED = `CASE WHEN w.status = 'closed' OR NOW() > w.closes_at THEN 'closed' WHEN NOW() < w.opens_at THEN 'scheduled' ELSE 'open' END`;

export async function listWindows({ termId } = {}) {
  const list = await rows(`SELECT w.id, w.term_id, w.window_type, w.opens_at, w.closes_at, w.applies_to, w.status, t.code AS term_code, ${COMPUTED} AS current_status
    FROM registration_windows w JOIN terms t ON t.id = w.term_id ${termId ? 'WHERE w.term_id = :termId' : ''} ORDER BY w.opens_at DESC`, { termId });
  return list.map((row) => ({ ...row, appliesTo: json(row.appliesTo, null) }));
}

export async function saveWindow(input, actor, id = null) {
  if (input.opensAt >= input.closesAt) throw invalid('closesAt', 'Closing time must be after opening time.');
  if (!await one('SELECT id FROM terms WHERE id = :id', { id: input.termId })) throw invalid('termId', 'Choose an existing term.');
  const row = { termId: input.termId, windowType: input.windowType, opensAt: new Date(input.opensAt), closesAt: new Date(input.closesAt), appliesTo: input.appliesTo ? JSON.stringify(input.appliesTo) : null, status: input.status };
  if (id) {
    const before = await one('SELECT * FROM registration_windows WHERE id = :id', { id });
    if (!before) throw notFound('Registration window');
    await exec(`UPDATE registration_windows SET term_id = :termId, window_type = :windowType, opens_at = :opensAt, closes_at = :closesAt, applies_to = :appliesTo, status = :status WHERE id = :id`, { ...row, id });
    await audit({ userId: actor.userId, action: 'update', entityType: 'registration_window', entityId: id, before, after: input, context: actor.context });
    return (await listWindows()).find((item) => Number(item.id) === Number(id));
  }
  const newId = await insertRow('registration_windows', { ...row, appliesTo: input.appliesTo ?? null });
  await audit({ userId: actor.userId, action: 'create', entityType: 'registration_window', entityId: newId, after: input, context: actor.context });
  return (await listWindows()).find((item) => Number(item.id) === Number(newId));
}

function appliesToStudent(row, student) {
  const applies = json(row.appliesTo, null);
  if (!applies) return true;
  const programs = (applies.programIds ?? []).map(String);
  const batches = (applies.batchIds ?? []).map(String);
  return (!programs.length || programs.includes(String(student.programId))) && (!batches.length || batches.includes(String(student.batchId)));
}

/** The open window of a type that applies to this student's programme and batch, or null. */
export async function openWindow(termId, types, student, transaction) {
  const list = await rows(`SELECT id, window_type, opens_at, closes_at, applies_to FROM registration_windows
    WHERE term_id = :termId AND window_type IN (:types) AND status <> 'closed' AND opens_at <= NOW() AND closes_at >= NOW() ORDER BY opens_at DESC`, { termId, types }, transaction);
  return list.find((row) => appliesToStudent(row, student)) ?? null;
}

/** The next window that has not opened yet, so a closed registration page can say when it opens (S-04). */
export async function nextWindow(termId, types, student, transaction) {
  const list = await rows(`SELECT id, window_type, opens_at, closes_at, applies_to FROM registration_windows
    WHERE term_id = :termId AND window_type IN (:types) AND status <> 'closed' AND opens_at > NOW() ORDER BY opens_at`, { termId, types }, transaction);
  const next = list.find((row) => appliesToStudent(row, student));
  return next ? { windowType: next.windowType, opensAt: next.opensAt, closesAt: next.closesAt } : null;
}
