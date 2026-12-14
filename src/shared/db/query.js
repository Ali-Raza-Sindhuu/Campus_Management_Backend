import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';

const camel = (key) => key.replace(/_([a-z0-9])/g, (_match, letter) => letter.toUpperCase());

const BOOLEAN_PREFIXES = ['is', 'has', 'requires'];
const isBooleanKey = (key) => BOOLEAN_PREFIXES.some((prefix) => key.startsWith(prefix) && key[prefix.length] === key[prefix.length]?.toUpperCase());

/** Converts a DB row to an API object: camelCase keys, booleans for is/has/requires flags, numbers for DECIMAL strings in `numericKeys`. */
export function toApi(row, numericKeys = []) {
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    const name = camel(key);
    if (isBooleanKey(name) && (value === 0 || value === 1)) result[name] = value === 1;
    else if (numericKeys.includes(name) && value !== null) result[name] = Number(value);
    else result[name] = value;
  }
  return result;
}

/** Runs a SELECT and returns camelCased rows. Services use this or Sequelize models — never controllers. */
export async function select(sql, replacements = {}, numericKeys = []) {
  const rows = await sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
  return rows.map((row) => toApi(row, numericKeys));
}

export async function selectOne(sql, replacements = {}, numericKeys = []) {
  const [row] = await select(sql, replacements, numericKeys);
  return row ?? null;
}

/** Inserts a row given camelCase keys; returns the new id. Pass `transaction` when inside one. */
export async function insertRow(table, row, transaction) {
  const columns = Object.keys(row);
  const snake = columns.map((column) => column.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`));
  const values = columns.map((column) => {
    const value = row[column];
    return value !== null && typeof value === 'object' && !(value instanceof Date) ? JSON.stringify(value) : value;
  });
  const [id] = await sequelize.query(
    `INSERT INTO ${table} (${snake.map((column) => `\`${column}\``).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    { replacements: values, type: QueryTypes.INSERT, transaction },
  );
  return id;
}

/** Parses a JSON column that MariaDB may return as a string. */
export function json(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
