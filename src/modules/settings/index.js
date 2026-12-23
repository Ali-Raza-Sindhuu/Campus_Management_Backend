import { Router } from 'express';
import { handle, ok } from '../../shared/http/response.js';
import { settingsRouter } from './admin.routes.js';
import { getInstitution, getSettings } from './settings.service.js';

export const adminRouter = settingsRouter;

export { getInstitution, getSettings };

export const publicRouter = Router();

publicRouter.get('/institution', handle(async (_request, response) => {
  const institution = await getInstitution() ?? {
    name: 'Northbridge University',
    shortName: 'NBU',
    tagline: 'A connected campus for ambitious learners.',
    about: 'Northbridge University brings academic excellence, opportunity and community together.',
    establishedYear: null,
    socialLinks: {},
  };
  const settings = await getSettings(['public.stats', 'public.library.hours', 'document.texts']);
  ok(response, { ...institution, stats: settings['public.stats'] ?? {}, libraryHours: settings['public.library.hours'] ?? null, documents: settings['document.texts'] ?? {} });
}));
