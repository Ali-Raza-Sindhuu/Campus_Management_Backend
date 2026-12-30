import path from 'node:path';
import { Router } from 'express';
import { AppError } from '../../shared/errors/AppError.js';
import { handle, ok } from '../../shared/http/response.js';
import { requirePermission } from '../identity/index.js';
import { manual, SCREENS } from './build.js';
import { MANUAL_PAGES } from './pages.js';
import { databaseSchema } from './schema.service.js';
import { systemMap } from './system-map.js';

/** `/api/v1/admin/manual/*` — the User Manual (docs/03 §8). Read-only and fictional; only the page Database reads the structure of the real database, never its rows. */
export const adminRouter = Router();

adminRouter.use('/manual', (_request, response, next) => {
  response.set('Cache-Control', 'private, no-store');
  next();
});

const [featuresPage, systemPage, detailsPage, flowsPage, databasePage, productionPage] = MANUAL_PAGES;
const page = ({ slug, title, permission }, body) => adminRouter.get(`/manual/${slug}`, requirePermission(permission), handle(async (_request, response) => {
  ok(response, { revision: manual.revision, title, ...(typeof body === 'function' ? await body() : body) });
}));

page(featuresPage, { modules: manual.modules, covers: manual.covers, features: manual.features });
page(systemPage, { system: systemMap });
page(detailsPage, {
  overview: {
    edition: manual.revision,
    modules: manual.modules.length,
    features: manual.features.length,
    screenshots: manual.features.filter((feature) => feature.picture).length,
    description: 'Explore the campus management system through every screen: what it shows, its controls, its workflow and a worked example.',
  },
  modules: manual.modules,
  covers: manual.covers,
  features: manual.features,
  flows: manual.flows,
  forms: manual.forms,
});
page(productionPage, manual.production);
page(flowsPage, { modules: manual.modules, covers: manual.covers, features: manual.features, flows: manual.flows });
page(databasePage, databaseSchema);

adminRouter.get('/manual/modules-flows/forms/:id', requirePermission(flowsPage.permission), handle(async (request, response) => {
  if (!Object.hasOwn(manual.forms, request.params.id)) throw new AppError(404, 'NOT_FOUND', 'Manual form example not found.');
  ok(response, manual.forms[request.params.id]);
}));

/** The picture of a real screen. The id is looked up in the list of known files, never used as a path by itself. */
adminRouter.get('/manual/screens/:id', requirePermission(MANUAL_PAGES.map((entry) => entry.permission)), handle(async (request, response) => {
  if (!manual.pictures.has(request.params.id)) throw new AppError(404, 'NOT_FOUND', 'There is no picture of this screen.');
  response.set({ 'Cache-Control': 'private, max-age=86400', 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff' }).sendFile(path.join(SCREENS, `${request.params.id}.webp`));
}));
