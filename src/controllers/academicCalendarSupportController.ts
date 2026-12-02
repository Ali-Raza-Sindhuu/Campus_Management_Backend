import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  getCurrentTerm,
  getTermCalendar,
  getUpcomingCalendar,
  lookupTerms,
} from '../services/academicCalendarSupportService.js';

const idSchema = z.coerce.number().int().positive();

export async function getCurrentTermResource(_request: Request, response: Response): Promise<void> {
  response.json({
    success: true,
    message: 'Current term retrieved',
    data: await getCurrentTerm(),
  });
}

export async function getTermCalendarResource(request: Request, response: Response): Promise<void> {
  const id = idSchema.safeParse(request.params.id);
  if (!id.success) {
    response.status(404).json({ success: false, message: 'Term not found', errors: [] });
    return;
  }
  const events = await getTermCalendar(id.data);
  if (events === null) {
    response.status(404).json({ success: false, message: 'Term not found', errors: [] });
    return;
  }
  response.json({ success: true, message: 'Term calendar retrieved', data: events });
}

export async function getUpcomingCalendarResource(request: Request, response: Response): Promise<void> {
  const limit = z.coerce.number().int().min(1).max(100).safeParse(request.query.limit);
  if (!limit.success) {
    response.status(422).json({
      success: false,
      message: 'Invalid calendar limit',
      errors: [{ code: 'custom', path: ['limit'], message: 'Limit must be between 1 and 100' }],
    });
    return;
  }
  response.json({
    success: true,
    message: 'Upcoming academic calendar dates retrieved',
    data: await getUpcomingCalendar(limit.data),
  });
}

export async function lookupTermsResource(request: Request, response: Response): Promise<void> {
  const parsed = z.object({
    academicYearId: z.coerce.number().int().positive().optional(),
    status: z.string().trim().min(1).optional(),
  }).strict().safeParse(request.query);
  if (!parsed.success) {
    response.status(422).json({
      success: false,
      message: 'Invalid term lookup filters',
      errors: parsed.error.issues,
    });
    return;
  }
  response.json({
    success: true,
    message: 'Terms retrieved',
    data: await lookupTerms(parsed.data),
  });
}
