import { Router } from 'express';
import { z } from 'zod';
import { handle, ok } from '../../shared/http/response.js';
import { accessOf, auditContext, requirePermission } from '../identity/index.js';
import { getDashboard } from './dashboard.service.js';
import { exportReport, listReports, runReport } from './reports.service.js';

/** `/api/v1/admin/*` routes of the Reports module (A-001 Dashboard, A-921 Reports). Session and portal guards are applied in app.js. */
export const adminRouter = Router();

const optional = (schema) => z.preprocess((value) => (value === '' || value === null ? undefined : value), schema.optional());
const id = optional(z.coerce.number().int().positive());
const day = optional(z.iso.date('Choose a date'));
const filters = z.object({ termId: id, cycleId: id, runId: id, programId: id, departmentId: id, from: day, to: day });
const key = (request) => z.string().max(40).parse(request.params.key);

adminRouter.get('/dashboard', requirePermission('dashboard.overview.view'), handle(async (request, response) => {
  ok(response, await getDashboard(await accessOf(request)));
}));
adminRouter.get('/reports', requirePermission('reports.catalogue.view'), handle(async (request, response) => {
  ok(response, listReports(await accessOf(request)));
}));
adminRouter.get('/reports/:key', requirePermission('reports.catalogue.view'), handle(async (request, response) => {
  ok(response, await runReport(await accessOf(request), key(request), filters.parse(request.query)));
}));
adminRouter.post('/reports/:key/export', requirePermission('reports.catalogue.export'), handle(async (request, response) => {
  ok(response, await exportReport(await accessOf(request), key(request), filters.parse(request.body ?? {}), { userId: request.auth.userId, context: auditContext(request) }));
}));
