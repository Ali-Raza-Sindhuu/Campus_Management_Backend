import { exec, one, rows } from '../teaching/shared.js';

/** Personal notifications — docs/13 §13.3 (NT1–NT3): one line for one person in one portal, shown by the bell. */
const KEEP = 60; // days

/** NT1: called by the module that did the work, in its transaction. People without a login are left out. */
export async function notify(userIds, { portal = 'student', category, title, body = null, link = null }, transaction) {
  const people = [...new Set([userIds].flat().filter(Boolean).map(Number))];
  const text = { portal, category, title: title.slice(0, 160), body: body?.slice(0, 400) || null, link };
  for (let start = 0; start < people.length; start += 500) await exec('INSERT INTO notifications (user_id, portal, category, title, body, link) SELECT id, :portal, :category, :title, :body, :link FROM users WHERE id IN (:ids)', { ...text, ids: people.slice(start, start + 500) }, transaction);
  return people.length;
}
/** The same for the student with this id. */
export async function notifyStudent(studentId, message, transaction) {
  const student = await one('SELECT user_id FROM students WHERE id = :studentId', { studentId }, transaction);
  return notify(student?.userId, message, transaction);
}

export async function listNotifications(userId, portal) {
  const items = await rows(`SELECT id, category, title, body, link, read_at, created_at FROM notifications WHERE user_id = :userId AND portal = :portal AND created_at > DATE_SUB(NOW(3), INTERVAL ${KEEP} DAY) ORDER BY id DESC LIMIT 50`, { userId, portal });
  return { items, unread: items.filter((row) => !row.readAt).length };
}
export async function readNotifications(userId, portal, id = null) {
  await exec(`UPDATE notifications SET read_at = NOW(3) WHERE user_id = :userId AND portal = :portal AND read_at IS NULL${id ? ' AND id = :id' : ''}`, { userId, portal, id });
  return listNotifications(userId, portal);
}
