import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { z } from 'zod';
import { config } from '../config/env.js';
import { sequelize } from '../db/connection.js';

const safeTable = /^[a-z][a-z0-9_]{0,119}$/;
const blockedTables = new Set(['users', 'auth_sessions', 'audit_logs', 'db_test_runs', 'db_test_records']);
const testableTables = new Set(['departments', 'degrees', 'programs', 'admission_sessions']);
const sensitive = /password|token|secret|hash|file_path/i;

function enabled(response: Response): boolean {
  if (!config.databaseTesting.enabled || config.nodeEnv === 'production' || config.databaseTesting.environment !== 'test' || !config.database.name.endsWith('_test')) { response.status(404).json({ success: false, message: 'Database testing console is disabled', errors: [] }); return false; }
  return true;
}
async function tables(): Promise<string[]> {
  const rows = await sequelize.query<Record<string, string>>('SHOW FULL TABLES WHERE Table_type = \'BASE TABLE\'', { type: QueryTypes.SELECT });
  return rows.map((row) => Object.values(row)[0]).filter(Boolean).sort();
}
function assertTable(table: string, available: string[]): void { if (!safeTable.test(table) || !available.includes(table)) throw new Error('Unknown database table'); }
function redact(record: Record<string, unknown>): Record<string, unknown> { return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, sensitive.test(key) ? '[redacted]' : value])); }

export async function databaseOverview(_request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const names = await tables();
  const [database] = await sequelize.query<{ name: string }>('SELECT DATABASE() AS name', { type: QueryTypes.SELECT });
  const migrations = await sequelize.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name', { type: QueryTypes.SELECT }).catch(() => []);
  const columnCount = await sequelize.query<{ count: number }>('SELECT COUNT(*) AS count FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()', { type: QueryTypes.SELECT });
  const relationships = await sequelize.query<{ count: number }>(`SELECT COUNT(*) AS count FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL`, { type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Database testing overview retrieved', data: { databaseName: database?.name, environment: config.nodeEnv, tables: names.length, columns: Number(columnCount[0]?.count ?? 0), models: Object.keys(sequelize.models).length, migrations: migrations.length, relationships: Number(relationships[0]?.count ?? 0), migrationNames: migrations.map((item) => item.name), testConsole: 'ENABLED_TEST_DATABASE' } });
}

export async function databaseTables(_request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const names = await tables();
  const data = await Promise.all(names.map(async (table) => {
    const columns = await sequelize.query<Record<string, unknown>>(`SHOW COLUMNS FROM \`${table}\``, { type: QueryTypes.SELECT });
    const primary = columns.find((column) => column.Key === 'PRI');
    const count = await sequelize.query<{ count: number }>(`SELECT COUNT(*) AS count FROM \`${table}\``, { type: QueryTypes.SELECT });
    return { tableName: table, model: Object.values(sequelize.models).find((model) => model.getTableName() === table)?.name ?? null, recordCount: Number(count[0]?.count ?? 0), primaryKey: primary?.Field ?? null, crudAvailable: testableTables.has(table) && !blockedTables.has(table), verificationStatus: 'DISCOVERED' };
  }));
  response.json({ success: true, message: 'Database tables retrieved', data });
}

export async function databaseSchema(request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const table = String(request.params.table); const available = await tables(); assertTable(table, available);
  const columns = await sequelize.query<Record<string, unknown>>(`SHOW FULL COLUMNS FROM \`${table}\``, { type: QueryTypes.SELECT });
  const foreignKeys = await sequelize.query<Record<string, unknown>>(`SELECT COLUMN_NAME AS columnName, REFERENCED_TABLE_NAME AS referencedTable, REFERENCED_COLUMN_NAME AS referencedColumn FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND REFERENCED_TABLE_NAME IS NOT NULL`, { replacements: { table }, type: QueryTypes.SELECT });
  const indexes = await sequelize.query<Record<string, unknown>>(`SHOW INDEX FROM \`${table}\``, { type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Table schema retrieved', data: { table, columns, foreignKeys, indexes } });
}

export async function databaseRecords(request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const table = String(request.params.table); const available = await tables(); assertTable(table, available);
  const limit = Math.min(100, Math.max(1, Number(request.query.limit ?? 25))); const offset = Math.max(0, Number(request.query.offset ?? 0));
  const rows = await sequelize.query<Record<string, unknown>>(`SELECT * FROM \`${table}\` LIMIT ${limit} OFFSET ${offset}`, { type: QueryTypes.SELECT });
  response.json({ success: true, message: 'Database records retrieved', data: rows.map(redact) });
}

export async function createDatabaseTestRun(request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const parsed = z.object({ label: z.string().trim().min(1).max(150) }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ success: false, message: 'A test run label is required', errors: parsed.error.issues }); return; }
  const id = randomUUID(); await sequelize.query('INSERT INTO db_test_runs (id, label, created_by, created_at) VALUES (:id, :label, :createdBy, NOW())', { replacements: { id, label: parsed.data.label, createdBy: request.authenticatedUser?.id ?? null } });
  response.status(201).json({ success: true, message: 'Test run created', data: { id, label: parsed.data.label } });
}

export async function createDatabaseTestRecord(request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const parsed = z.object({ runId: z.string().uuid(), table: z.string(), values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) }).safeParse(request.body);
  if (!parsed.success || !testableTables.has(parsed.data?.table ?? '')) { response.status(400).json({ success: false, message: 'Only approved test tables may receive test records', errors: parsed.success ? [] : parsed.error.issues }); return; }
  const model = Object.values(sequelize.models).find((item) => item.getTableName() === parsed.data.table); if (!model) { response.status(400).json({ success: false, message: 'No model is available for this table', errors: [] }); return; }
  const run = await sequelize.query('SELECT id FROM db_test_runs WHERE id = :id', { replacements: { id: parsed.data.runId }, type: QueryTypes.SELECT }); if (!run.length) { response.status(404).json({ success: false, message: 'Test run not found', errors: [] }); return; }
  let record;
  try { record = await model.create(parsed.data.values); } catch (error) {
    const message = error instanceof Error ? error.message : 'Database constraint rejected the test record';
    response.status(400).json({ success: false, message: 'Test record violates a database constraint', errors: [{ message }] });
    return;
  }
  const primaryKey = String(model.primaryKeyAttribute); const primaryValue = String(record.get(primaryKey));
  await sequelize.query('INSERT INTO db_test_records (run_id, table_name, primary_key, primary_value, created_at) VALUES (:runId, :table, :primaryKey, :primaryValue, NOW())', { replacements: { runId: parsed.data.runId, table: parsed.data.table, primaryKey, primaryValue } });
  response.status(201).json({ success: true, message: 'Test record inserted', data: redact(record.toJSON()) });
}

export async function deleteDatabaseTestRecord(request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const parsed = z.object({ runId: z.string().uuid(), table: z.string(), primaryValue: z.string() }).safeParse({ ...request.body, table: request.params.table, primaryValue: request.params.primaryValue });
  if (!parsed.success || !testableTables.has(parsed.data?.table ?? '')) { response.status(400).json({ success: false, message: 'Only registered test records may be deleted', errors: [] }); return; }
  const registry = await sequelize.query<{ primary_key: string }>('SELECT primary_key FROM db_test_records WHERE run_id = :runId AND table_name = :table AND primary_value = :primaryValue', { replacements: parsed.data, type: QueryTypes.SELECT }); if (!registry.length) { response.status(403).json({ success: false, message: 'Record is not registered to this test run', errors: [] }); return; }
  const model = Object.values(sequelize.models).find((item) => item.getTableName() === parsed.data.table); await model?.destroy({ where: { [registry[0].primary_key]: parsed.data.primaryValue } }); await sequelize.query('DELETE FROM db_test_records WHERE run_id = :runId AND table_name = :table AND primary_value = :primaryValue', { replacements: parsed.data }); response.json({ success: true, message: 'Test record deleted', data: null });
}

export async function updateDatabaseTestRecord(request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const parsed = z.object({ runId: z.string().uuid(), table: z.string(), primaryValue: z.string(), values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) }).safeParse({ ...request.body, table: request.params.table, primaryValue: request.params.primaryValue });
  if (!parsed.success || !testableTables.has(parsed.data?.table ?? '')) { response.status(400).json({ success: false, message: 'Only registered test records may be updated', errors: parsed.success ? [] : parsed.error.issues }); return; }
  const registry = await sequelize.query<{ primary_key: string }>('SELECT primary_key FROM db_test_records WHERE run_id = :runId AND table_name = :table AND primary_value = :primaryValue', { replacements: parsed.data, type: QueryTypes.SELECT }); if (!registry.length) { response.status(403).json({ success: false, message: 'Record is not registered to this test run', errors: [] }); return; }
  const model = Object.values(sequelize.models).find((item) => item.getTableName() === parsed.data.table); if (!model) { response.status(400).json({ success: false, message: 'No model is available for this table', errors: [] }); return; }
  const record = await model.findOne({ where: { [registry[0].primary_key]: parsed.data.primaryValue } }); if (!record) { response.status(404).json({ success: false, message: 'Test record not found', errors: [] }); return; }
  await record.update(parsed.data.values); response.json({ success: true, message: 'Test record updated', data: redact(record.toJSON()) });
}

export async function databaseTestReport(_request: Request, response: Response): Promise<void> {
  if (!enabled(response)) return;
  const [runs, records] = await Promise.all([
    sequelize.query<Record<string, unknown>>('SELECT id, label, created_at AS createdAt FROM db_test_runs ORDER BY created_at DESC', { type: QueryTypes.SELECT }),
    sequelize.query<Record<string, unknown>>('SELECT table_name AS tableName, COUNT(*) AS count FROM db_test_records GROUP BY table_name ORDER BY table_name', { type: QueryTypes.SELECT }),
  ]);
  response.json({ success: true, message: 'Database test report retrieved', data: { generatedAt: new Date().toISOString(), runs, registeredRecords: records } });
}
