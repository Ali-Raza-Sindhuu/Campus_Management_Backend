import { Router } from 'express';
import { handle, ok } from '../../shared/http/response.js';
import { notFound } from '../../shared/errors/AppError.js';
import { getInstitution, getSettings } from './settings.service.js';

export { getInstitution, getSettings };

export const publicRouter = Router();

publicRouter.get('/institution', handle(async (_request, response) => {
  const institution = await getInstitution();
  if (!institution) throw notFound('Institution profile is not configured');
  const settings = await getSettings(['public.stats', 'public.library.hours']);
  ok(response, { ...institution, stats: settings['public.stats'] ?? {}, libraryHours: settings['public.library.hours'] ?? null });
}));
