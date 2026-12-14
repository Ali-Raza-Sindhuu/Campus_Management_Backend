import { QueryTypes } from 'sequelize';

const toSnake = (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
const toDb = (value) => (value !== null && typeof value === 'object' && !(value instanceof Date) ? JSON.stringify(value) : value);

/** Inserts one row (camelCase keys) and returns its id. */
export async function insert(sequelize, tableName, row) {
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${tableName} (${columns.map((column) => `\`${toSnake(column)}\``).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  const [id] = await sequelize.query(sql, { replacements: columns.map((column) => toDb(row[column])), type: QueryTypes.INSERT });
  return id;
}

export async function isEmpty(sequelize, tableName) {
  const [{ total }] = await sequelize.query(`SELECT COUNT(*) AS total FROM ${tableName}`, { type: QueryTypes.SELECT });
  return Number(total) === 0;
}

export async function idsByCode(sequelize, tableName) {
  const rows = await sequelize.query(`SELECT id, code FROM ${tableName}`, { type: QueryTypes.SELECT });
  return Object.fromEntries(rows.map((row) => [row.code, row.id]));
}
