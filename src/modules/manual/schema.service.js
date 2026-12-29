import { select } from '../../shared/db/query.js';
import { DATABASE, SOFT_LINKS } from './database-map.js';

/**
 * A-985: the structure of the real database (names, types, keys), never a row of data. It cannot go stale, because it is
 * read from `information_schema` once per start; the sentences and modules come from database-map.js.
 */
const owner = new Map(Object.entries(DATABASE).flatMap(([group, tables]) => Object.entries(tables).map(([id, text]) => [id, { group, text }])));

async function read() {
  const [columns, keys, uniques] = await Promise.all([
    select(`SELECT table_name AS tab, column_name AS col, column_type AS kind, is_nullable AS empty_ok, column_key AS mark FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position`),
    select(`SELECT table_name AS tab, column_name AS col, referenced_table_name AS target FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL ORDER BY table_name, ordinal_position`),
    select(`SELECT table_name AS tab, MIN(column_name) AS col FROM information_schema.statistics WHERE table_schema = DATABASE() AND non_unique = 0 GROUP BY table_name, index_name HAVING COUNT(*) = 1`),
  ]);
  const alone = new Set(uniques.map((row) => `${row.tab}.${row.col}`));
  const known = new Set(columns.map((row) => row.tab));
  const links = [];
  const seen = new Set();
  const add = (from, column, to, soft) => {
    if (seen.has(`${from}.${column}`) || !known.has(from) || !known.has(to)) return;
    seen.add(`${from}.${column}`);
    links.push({ from, column, to, one: alone.has(`${from}.${column}`), ...(soft ? { soft: true } : {}) });
  };
  for (const row of keys) add(row.tab, row.col, row.target, false);
  for (const link of SOFT_LINKS) add(...link, true);
  const tables = new Map();
  for (const { tab, col, kind, emptyOk, mark } of columns) {
    if (!tables.has(tab)) tables.set(tab, { id: tab, group: owner.get(tab)?.group ?? 'Settings', text: owner.get(tab)?.text ?? '', columns: [] });
    const key = mark === 'PRI' ? 'primary' : seen.has(`${tab}.${col}`) ? 'link' : alone.has(`${tab}.${col}`) ? 'unique' : null;
    tables.get(tab).columns.push({ name: col, type: String(kind).replace(/ unsigned/i, '').replace(/^bigint(\(\d+\))?/i, 'number').replace(/^(tinyint\(1\))/i, 'yes / no').toLowerCase(), required: emptyOk === 'NO', ...(key ? { key } : {}) });
  }
  return { groups: Object.keys(DATABASE), tables: [...tables.values()], links };
}

let memory;
export const databaseSchema = () => (memory ??= read().catch((error) => { memory = undefined; throw error; }));
