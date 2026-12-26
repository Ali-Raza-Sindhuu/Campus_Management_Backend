import { Router } from 'express';
import { AppError } from '../../shared/errors/AppError.js';
import { handle, ok } from '../../shared/http/response.js';
import { requirePermission } from '../identity/index.js';
import { manual } from './build.js';
import { MANUAL_PAGES } from './pages.js';
import { systemMap } from './system-map.js';

/** `/api/v1/admin/manual/*` — the User Manual (docs/03 §8). Read-only, fictional examples, never read from the database. */
export const adminRouter = Router();

adminRouter.use('/manual', (_request, response, next) => {
  response.set('Cache-Control', 'private, no-store');
  next();
});

const [featuresPage, systemPage, flowsPage] = MANUAL_PAGES;
const page = ({ slug, title, permission }, body) => adminRouter.get(`/manual/${slug}`, requirePermission(permission), handle(async (_request, response) => {
  ok(response, { revision: manual.revision, title, ...body });
}));

page(featuresPage, { modules: manual.modules, features: manual.features });
page(systemPage, { system: systemMap });
page(flowsPage, { modules: manual.modules, features: manual.features, flows: manual.flows });

adminRouter.get('/manual/modules-flows/forms/:id', requirePermission(flowsPage.permission), handle(async (request, response) => {
  if (!Object.hasOwn(manual.forms, request.params.id)) throw new AppError(404, 'NOT_FOUND', 'Manual form example not found.');
  ok(response, manual.forms[request.params.id]);
}));
