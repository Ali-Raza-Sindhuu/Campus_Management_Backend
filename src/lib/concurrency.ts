import { createHash } from 'node:crypto';
import { ConflictError } from './errors.js';
import { sequelize } from '../db/connection.js';
import { Model, QueryTypes, type Transaction } from 'sequelize';

export async function withTransaction<T>(fn: (transaction: Transaction) => Promise<T>, options: Parameters<typeof sequelize.transaction>[0] = {}): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try { return await sequelize.transaction(options, fn); } catch (error) {
      lastError = error;
      if (!/deadlock|lock wait timeout/i.test(error instanceof Error ? error.message : String(error)) || attempt === 3) throw error;
    }
  }
  throw lastError;
}

export async function nextValue(name: string, scope = 'GLOBAL', transaction?: Transaction): Promise<number> {
  let rows = await sequelize.query<{ current_value: number }>('SELECT current_value FROM sequences WHERE name = :name AND scope = :scope FOR UPDATE', { replacements: { name, scope }, type: QueryTypes.SELECT, transaction });
  if (rows.length === 0) {
    await sequelize.query(`INSERT IGNORE INTO sequences (name, scope, current_value, updated_at) VALUES (:name, :scope, 0, NOW())`, { replacements: { name, scope }, type: QueryTypes.INSERT, transaction });
    rows = await sequelize.query<{ current_value: number }>('SELECT current_value FROM sequences WHERE name = :name AND scope = :scope FOR UPDATE', { replacements: { name, scope }, type: QueryTypes.SELECT, transaction });
  }
  const value = Number(rows[0]?.current_value ?? 0) + 1;
  await sequelize.query('UPDATE sequences SET current_value = :value, updated_at = NOW() WHERE name = :name AND scope = :scope', { replacements: { value, name, scope }, type: QueryTypes.UPDATE, transaction });
  return value;
}

export async function claimJob(jobName: string, periodKey: string): Promise<boolean> {
  try { await sequelize.query('INSERT INTO job_runs (job_name, period_key, status, started_at) VALUES (:jobName, :periodKey, \'RUNNING\', NOW())', { replacements: { jobName, periodKey }, type: QueryTypes.INSERT }); return true; }
  catch (error) { if ((error as { name?: string }).name === 'SequelizeUniqueConstraintError') return false; throw error; }
}

export async function updateWithVersion<T extends Model>(model: T, expectedVersion: number, changes: Record<string, unknown>, transaction?: Transaction): Promise<T> {
  const update = async (tx: Transaction): Promise<T> => {
    await model.reload({ transaction: tx, lock: tx.LOCK.UPDATE });
    if (Number(model.get('version')) !== expectedVersion) throw new ConflictError('The record was changed by another request. Reload and try again.');
    await model.update({ ...changes, version: expectedVersion + 1 }, { transaction: tx });
    return model;
  };
  return transaction ? update(transaction) : sequelize.transaction(update);
}

export const requestHash = (body: unknown): string => createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
