import { Router } from 'express';
import { handle, ok } from '../../shared/http/response.js';
import { accessOf, requirePermission } from '../identity/index.js';
import { getDashboard } from './dashboard.service.js';

/** `/api/v1/admin/*` routes of the Reports module (A-001 Dashboard). Session and portal guards are applied in app.js. */
export const adminRouter = Router();

adminRouter.get('/dashboard', requirePermission('dashboard.overview.view'), handle(async (request, response) => {
  ok(response, await getDashboard(await accessOf(request)));
}));
