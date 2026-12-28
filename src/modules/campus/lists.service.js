import { plural } from '../../shared/lib/plural.js';
import { audit } from '../identity/index.js';
import { exec, fail, insertRow, invalid, notFound, one, rows } from '../teaching/shared.js';

/** The two short lists behind rooms and assets (docs/13 §3.0, CA11): asset categories and room features. */
const LISTS = {
  'asset-categories': { table: 'asset_categories', entity: 'asset_category', what: 'Category', uses: '(SELECT COUNT(*) FROM assets a WHERE a.category_id = x.id)', item: 'item', check: (code) => (/^[A-Z]{3}$/.test(code) ? null : 'Use three letters. They start every tag.') },
  features: { table: 'features', entity: 'room_feature', what: 'Feature', uses: '(SELECT COUNT(*) FROM room_features a WHERE a.feature_id = x.id)', item: 'room', check: (code) => (/^[A-Z0-9_]{2,30}$/.test(code) ? null : 'Use 2–30 letters, digits or _.') },
};
const log = (actor, action, entityType, entityId, change) => audit({ userId: actor.userId, action, entityType, entityId, ...change, context: actor.context });
const read = (list, id) => one(`SELECT x.id, x.code, x.name, ${list.uses} AS uses FROM ${list.table} x WHERE x.id = :id`, { id }, undefined, ['uses']);

export const listEntries = (kind) => rows(`SELECT x.id, x.code, x.name, ${LISTS[kind].uses} AS uses FROM ${LISTS[kind].table} x ORDER BY x.name`, {}, undefined, ['uses']);

/** The code is given once: tags are printed with it. */
export async function saveEntry(kind, id, input, actor) {
  const list = LISTS[kind];
  const before = id ? await read(list, id) : null;
  if (id && !before) throw notFound(list.what);
  const code = before?.code ?? String(input.code ?? '').toUpperCase();
  const wrong = before ? null : list.check(code);
  if (wrong) throw invalid('code', wrong);
  const same = await one(`SELECT id, code FROM ${list.table} WHERE (code = :code OR name = :name) AND id <> :id LIMIT 1`, { code, name: input.name, id: id ?? 0 });
  if (same) throw same.code === code ? invalid('code', `${code} already exists.`) : invalid('name', 'This name is already in the list.');
  const saved = id ?? await insertRow(list.table, { code, name: input.name });
  if (id) await exec(`UPDATE ${list.table} SET name = :name WHERE id = :id`, { id, name: input.name });
  await log(actor, id ? 'update' : 'create', list.entity, saved, { before, after: { code, name: input.name } });
  return listEntries(kind);
}

export async function deleteEntry(kind, id, actor) {
  const list = LISTS[kind]; const before = await read(list, id);
  if (!before) throw notFound(list.what);
  if (before.uses) throw fail(409, 'IN_USE', `${plural(before.uses, list.item)} ${before.uses === 1 ? 'uses' : 'use'} "${before.name}", so it stays.`);
  await exec(`DELETE FROM ${list.table} WHERE id = :id`, { id });
  await log(actor, 'delete', list.entity, id, { before });
  return listEntries(kind);
}
