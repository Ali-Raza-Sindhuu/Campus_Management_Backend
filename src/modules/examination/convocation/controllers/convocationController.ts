import type { Request, Response } from 'express';
import { z } from 'zod';
import { actorId, fail, ok, paramId } from '../../../../lib/apiHelpers.js';
import {
  assignConvocationAward,
  convocationAttendeesCsv,
  createConvocationEvent,
  deleteConvocationEvent,
  generateConvocationInvitations,
  getConvocationEvent,
  listConvocationEvents,
  listConvocationRegistrations,
  markConvocationAttendance,
  markConvocationAttendanceBulk,
  respondToConvocationInvitation,
  studentConvocationInvitation,
  studentConvocationInvitations,
  transitionConvocationEvent,
  updateConvocationEvent,
} from '../services/convocationService.js';

const id = z.coerce.number().int().positive();
const eventInput = z
  .object({
    title: z.string().trim().min(1).max(180),
    academicYearId: id,
    date: z.string().date(),
    venue: z.string().trim().min(1).max(255),
    registrationDeadline: z.string().date().nullable().optional(),
  })
  .strict();
const eventPatch = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    academicYearId: id.optional(),
    date: z.string().date().optional(),
    venue: z.string().trim().min(1).max(255).optional(),
    registrationDeadline: z.string().date().nullable().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();

export async function listEvents(_request: Request, response: Response): Promise<void> {
  ok(response, 'Convocation events loaded', await listConvocationEvents());
}

export async function getEvent(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  ok(response, 'Convocation event loaded', await getConvocationEvent(eventId));
}

export async function createEvent(request: Request, response: Response): Promise<void> {
  const input = eventInput.parse(request.body);
  if (input.registrationDeadline && input.registrationDeadline > input.date) {
    return fail(response, 'Registration deadline cannot be after the event date', [], 422);
  }
  ok(
    response,
    'Convocation event created',
    await createConvocationEvent(input, actorId(request) as number),
    {},
    201
  );
}

export async function updateEvent(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  const input = eventPatch.parse(request.body);
  if (input.registrationDeadline && input.date && input.registrationDeadline > input.date) {
    return fail(response, 'Registration deadline cannot be after the event date', [], 422);
  }
  const { expectedVersion, ...changes } = input;
  ok(
    response,
    'Convocation event updated',
    await updateConvocationEvent(
      eventId,
      { ...changes, expectedVersion },
      actorId(request) as number
    )
  );
}

export async function removeEvent(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  await deleteConvocationEvent(eventId, actorId(request) as number);
  response.status(204).end();
}

export async function transitionEvent(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  const body = z
    .object({
      status: z.enum(['OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED']),
      expectedVersion: z.number().int().nonnegative(),
    })
    .strict()
    .parse(request.body);
  ok(
    response,
    'Convocation event status changed',
    await transitionConvocationEvent(
      eventId,
      body.status,
      body.expectedVersion,
      actorId(request) as number
    )
  );
}

export async function generateInvitations(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  ok(
    response,
    'Convocation invitations generated',
    await generateConvocationInvitations(eventId, actorId(request) as number)
  );
}

export async function studentInvitations(request: Request, response: Response): Promise<void> {
  ok(
    response,
    'Convocation invitations loaded',
    await studentConvocationInvitations(actorId(request) as number)
  );
}

export async function studentInvitation(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  ok(
    response,
    'Convocation invitation loaded',
    await studentConvocationInvitation(eventId, actorId(request) as number)
  );
}

export async function respondInvitation(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  const body = z
    .object({
      status: z.enum(['CONFIRMED', 'DECLINED']),
      guestCount: z.number().int().min(0).max(10).optional(),
    })
    .strict()
    .parse(request.body);
  ok(
    response,
    'Convocation invitation response recorded',
    await respondToConvocationInvitation(
      eventId,
      actorId(request) as number,
      body.status,
      body.guestCount
    )
  );
}

export async function registrations(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  ok(response, 'Convocation registrations loaded', await listConvocationRegistrations(eventId));
}

export async function attendance(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  const registrationId = paramId(request, 'registrationId');
  if (!eventId || !registrationId) return fail(response, 'eventId and registrationId are required');
  const body = z
    .object({ status: z.enum(['ATTENDED', 'ABSENT']) })
    .strict()
    .parse(request.body);
  ok(
    response,
    'Convocation attendance recorded',
    await markConvocationAttendance(
      eventId,
      registrationId,
      body.status,
      actorId(request) as number
    )
  );
}

export async function bulkAttendance(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  const body = z
    .object({
      marks: z
        .array(z.object({ registrationId: id, status: z.enum(['ATTENDED', 'ABSENT']) }).strict())
        .min(1)
        .max(500),
    })
    .strict()
    .parse(request.body);
  const uniqueIds = new Set(body.marks.map(({ registrationId }) => registrationId));
  if (uniqueIds.size !== body.marks.length)
    return fail(response, 'A registration may only be marked once per request');
  ok(
    response,
    'Convocation attendance recorded',
    await markConvocationAttendanceBulk(eventId, body.marks, actorId(request) as number)
  );
}

export async function award(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  const registrationId = paramId(request, 'registrationId');
  if (!eventId || !registrationId) return fail(response, 'eventId and registrationId are required');
  const body = z
    .object({ award: z.string().trim().min(1).max(255).nullable() })
    .strict()
    .parse(request.body);
  ok(
    response,
    'Convocation award assigned',
    await assignConvocationAward(eventId, registrationId, body.award, actorId(request) as number)
  );
}

export async function attendeesCsv(request: Request, response: Response): Promise<void> {
  const eventId = paramId(request, 'eventId');
  if (!eventId) return fail(response, 'eventId is required');
  const csv = await convocationAttendeesCsv(eventId);
  response
    .type('text/csv; charset=utf-8')
    .setHeader(
      'Content-Disposition',
      `attachment; filename="convocation-${eventId}-attendees.csv"`
    );
  response.status(200).send(csv);
}
