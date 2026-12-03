import type { Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { hrSequelize as sequelize } from '../../../../db/hrConnection.js';
import { z } from 'zod';
import { ok, created, parseBody, paramId } from '../../access/services/hrHttp.js';
import {
  REPORT_KEYS,
  listSavedReports,
  createSavedReport,
  getSavedReport,
  updateSavedReport,
  deleteSavedReport,
  runReport,
  runSavedReport,
  listNotificationRules,
  createNotificationRule,
  updateNotificationRule,
  listNotifications,
  markNotificationRead,
  runHrMaintenance,
} from '../services/reportsService.js';
import { HrError } from '../../../../services/hr/hrErrors.js';

function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => JSON.stringify(row[h] ?? '')).join(','));
  }
  return lines.join('\n');
}

// ---- REPORT CATALOGUE ----
export async function listHrAuditLogHandler(request: Request, response: Response): Promise<void> {
  const limit = Math.min(Math.max(Number.parseInt(String(request.query.limit ?? '50'), 10) || 50, 1), 200);
  const offset = Math.max(Number.parseInt(String(request.query.offset ?? '0'), 10) || 0, 0);
  const rows = await sequelize.query<{
    id: number;
    actor_user_id: number | null;
    action: string;
    entity_type: string;
    entity_id: string | null;
    metadata: unknown;
    created_at: Date;
  }>(
    'SELECT id, actor_user_id, action, entity_type, entity_id, metadata, created_at FROM audit_logs ORDER BY created_at DESC LIMIT :limit OFFSET :offset',
    { replacements: { limit, offset }, type: QueryTypes.SELECT },
  );
  ok(response, 'Audit log retrieved', rows);
}

export async function listReportCatalogueHandler(_request: Request, response: Response): Promise<void> {
  ok(response, 'OK', REPORT_KEYS.map((key) => ({ key })));
}

export async function runReportByKeyHandler(request: Request, response: Response): Promise<void> {
  const key = String(request.params.key ?? '').toUpperCase();
  if (!(REPORT_KEYS as readonly string[]).includes(key)) throw new HrError('Unknown report key', 404);

  const { format, ...filters } = request.query as Record<string, unknown>;
  const result = await runReport(key as (typeof REPORT_KEYS)[number], filters);

  if (format === 'csv') {
    response.setHeader('Content-Type', 'text/csv');
    response.setHeader('Content-Disposition', `attachment; filename="${key.toLowerCase()}.csv"`);
    response.send(toCsv(result.rows));
    return;
  }
  ok(response, 'OK', result);
}

// ---- SAVED REPORTS ----
export async function listSavedReportsHandler(_request: Request, response: Response): Promise<void> {
  const rows = await listSavedReports();
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createSavedReportHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(64),
      name: z.string().min(1).max(200),
      queryType: z.enum(REPORT_KEYS),
      params: z.record(z.string(), z.any()).optional(),
    }).strict(),
    request.body
  );
  const createdBy = request.authenticatedUser?.id ?? null;
  const row = await createSavedReport({ ...data, params: data.params ?? null, createdBy });
  created(response, 'Saved report created', row.toJSON());
}

export async function getSavedReportHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const row = await getSavedReport(id);
  ok(response, 'OK', row.toJSON());
}

export async function updateSavedReportHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(
    z.object({
      name: z.string().min(1).max(200).optional(),
      params: z.record(z.string(), z.any()).nullable().optional(),
    }).strict(),
    request.body
  );
  const row = await updateSavedReport(id, data);
  ok(response, 'Saved report updated', row.toJSON());
}

export async function deleteSavedReportHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  await deleteSavedReport(id);
  ok(response, 'Saved report deleted', null);
}

export async function runSavedReportHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const result = await runSavedReport(id);
  ok(response, 'Report executed', result);
}

// ---- NOTIFICATION RULES ----
export async function listNotificationRulesHandler(_request: Request, response: Response): Promise<void> {
  const rows = await listNotificationRules();
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function createNotificationRuleHandler(request: Request, response: Response): Promise<void> {
  const data = parseBody(
    z.object({
      code: z.string().min(1).max(64),
      triggerType: z.enum([
        'DOCUMENT_EXPIRY',
        'CONTRACT_EXPIRY',
        'PROBATION_DEADLINE',
        'RETIREMENT_APPROACHING',
        'TENURE_REVIEW_DUE',
      ]),
      threshold: z.record(z.string(), z.any()).optional(),
      recipients: z.record(z.string(), z.any()),
      isActive: z.boolean().optional(),
    }).strict(),
    request.body
  );
  const row = await createNotificationRule({ ...data, threshold: data.threshold ?? null });
  created(response, 'Notification rule created', row.toJSON());
}

export async function updateNotificationRuleHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const data = parseBody(
    z.object({
      threshold: z.record(z.string(), z.any()).nullable().optional(),
      recipients: z.record(z.string(), z.any()).optional(),
      isActive: z.boolean().optional(),
    }).strict(),
    request.body
  );
  const row = await updateNotificationRule(id, data);
  ok(response, 'Notification rule updated', row.toJSON());
}

// ---- NOTIFICATIONS ----
export async function listNotificationsHandler(request: Request, response: Response): Promise<void> {
  const unreadOnly = request.query.unreadOnly === 'true';
  const rows = await listNotifications({ userId: request.authenticatedUser?.id ?? 0, unreadOnly });
  ok(response, 'OK', rows.map((r) => r.toJSON()));
}

export async function markNotificationReadHandler(request: Request, response: Response): Promise<void> {
  const id = paramId(request);
  const row = await markNotificationRead(id, request.authenticatedUser?.id ?? 0);
  ok(response, 'Notification marked read', row.toJSON());
}

// ---- MAINTENANCE ----
export async function runMaintenanceHandler(_request: Request, response: Response): Promise<void> {
  const summary = await runHrMaintenance();
  ok(response, 'Maintenance run completed', summary);
}