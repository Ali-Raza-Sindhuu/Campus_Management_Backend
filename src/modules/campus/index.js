import { Router } from 'express';
import { z } from 'zod';
import { handle, ok } from '../../shared/http/response.js';
import { facilitiesRouter } from './admin.routes.js';
import { getCampusStats, listPublicBuildings, roomLookup } from './campus.service.js';

export { getCampusStats, listPublicBuildings };

const BUILDING_TYPES = ['academic', 'administrative', 'library', 'hostel', 'sports', 'medical', 'cafeteria', 'mosque', 'auditorium', 'mixed', 'utility'];

export const publicRouter = Router();

publicRouter.get('/campus/buildings', handle(async (request, response) => {
  const { type } = z.object({ type: z.enum(BUILDING_TYPES).optional() }).parse(request.query);
  ok(response, await listPublicBuildings({ type }));
}));

/** Admin endpoints — mounted under /api/v1/admin (app.js). */
export const adminRouter = Router();

adminRouter.get('/lookups/rooms', handle(async (request, response) => {
  const search = z.string().trim().max(60).optional().parse(request.query.search) || undefined;
  ok(response, await roomLookup({ search }));
}));
adminRouter.use(facilitiesRouter);
export { TEACHING } from './admin.service.js';
/** For Admissions and Examinations: take and release a room through the same check as every booking (CA6). */
export { freeRoom, holdRoom, releaseRooms } from './holds.service.js';
