import { Router } from 'express';
import { z } from 'zod';
import { handle, paginated } from '../../shared/http/response.js';
import { paginationSchema } from '../../shared/http/query.js';
import { searchCatalogue } from './library.service.js';

export const publicRouter = Router();

publicRouter.get('/library/search', handle(async (request, response) => {
  const query = paginationSchema.extend({ type: z.enum(['book', 'journal', 'thesis', 'ebook', 'dvd']).optional() }).parse(request.query);
  paginated(response, await searchCatalogue(query), query);
}));
