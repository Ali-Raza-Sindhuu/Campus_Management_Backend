import type { Request, Response } from 'express';
import { z } from 'zod';
import { ok } from '../lib/apiHelpers.js';
import * as service from '../services/operationsService.js';

const id = z.coerce.number().int().positive();
const list = z.object({ page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().positive().max(100).default(20), q: z.string().optional() });
const base = z.record(z.string(), z.unknown());
const actor = (r: Request) => r.authenticatedUser?.id ?? null;
export async function listResource(r: Request, s: Response) { const q = list.parse(r.query); ok(s, 'Records loaded', await service.listResource(String(r.params.resource), q.page, q.pageSize, q.q)); }
export async function createResource(r: Request, s: Response) { ok(s, 'Record created', await service.createResource(String(r.params.resource), base.parse(r.body)), {}, 201); }
export async function updateResource(r: Request, s: Response) { ok(s, 'Record updated', await service.updateResource(String(r.params.resource), id.parse(r.params.id), base.parse(r.body))); }
export async function publicFacilities(_r: Request, s: Response) { ok(s, 'Public facilities loaded', await service.publicResource('buildings')); }
export async function publicServices(_r: Request, s: Response) { ok(s, 'Public services loaded', await service.publicResource('services')); }
const allocation = z.object({ studentUserId: id, bedId: id, semesterId: id.optional(), feePlanId: id.optional(), startDate: z.string(), }).strict();
export async function allocate(r: Request, s: Response) { ok(s, 'Hostel bed allocated', await service.allocate({ ...allocation.parse(r.body), actorId: actor(r) }), {}, 201); }
export async function closeAllocation(r: Request, s: Response) { ok(s, 'Hostel allocation closed', await service.closeAllocation(id.parse(r.params.id), r.path.endsWith('/transfer') ? 'TRANSFERRED' : 'VACATED', actor(r), r.body?.toBedId)); }
export async function transferAllocation(r: Request, s: Response) { const body = z.object({ toBedId: id }).strict().parse(r.body); ok(s, 'Hostel allocation transferred', await service.transferAllocation(id.parse(r.params.id), body.toBedId, actor(r))); }
const subscription = z.object({ personType: z.enum(['STUDENT','STAFF']), studentUserId: id.optional(), hrEmployeeId: id.optional(), routeVehicleId: id, stopId: id, startDate: z.string(), feePlanId: id.optional() }).strict();
export async function subscribe(r: Request, s: Response) { ok(s, 'Transport subscription created', await service.subscribe({ ...subscription.parse(r.body), actorId: actor(r) }), {}, 201); }
export async function endSubscription(r: Request, s: Response) { ok(s, 'Transport subscription ended', await service.endSubscription(id.parse(r.params.id), actor(r), r.path.endsWith('/end') ? 'ENDED' : 'CANCELLED')); }
export async function transferSubscription(r: Request, s: Response) { const body = z.object({ routeVehicleId: id, stopId: id }).strict().parse(r.body); ok(s, 'Transport subscription transferred', await service.transferSubscription(id.parse(r.params.id), body.routeVehicleId, body.stopId, actor(r))); }
export async function hostelClearance(r: Request, s: Response) { ok(s, 'Hostel clearance loaded', await service.hostelClearance(id.parse(r.params.studentId))); }
export async function transportClearance(r: Request, s: Response) { ok(s, 'Transport clearance loaded', await service.transportClearance(id.parse(r.params.personId))); }
export async function operationsClearance(r: Request, s: Response) { ok(s, 'Operations clearance loaded', await service.operationsClearance(r.authenticatedUser!.id)); }
export async function selfHostel(r: Request, s: Response) { ok(s, 'Hostel self service loaded', await service.hostelClearance(r.authenticatedUser!.id)); }
export async function createApplication(r: Request, s: Response) { ok(s, 'Hostel application submitted', await service.createHostelApplication(r.authenticatedUser!.id, base.parse(r.body)), {}, 201); }
const review = z.object({ status: z.enum(['APPROVED', 'REJECTED', 'WAITLISTED']), reason: z.string().trim().max(2000).nullable().optional() }).strict();
export async function reviewApplication(r: Request, s: Response) { const body = review.parse(r.body); ok(s, 'Hostel application reviewed', await service.reviewHostelApplication(id.parse(r.params.id), body.status, body.reason ?? null, actor(r))); }
export async function cancelApplication(r: Request, s: Response) { ok(s, 'Hostel application cancelled', await service.cancelHostelApplication(r.authenticatedUser!.id, id.parse(r.params.id))); }
export async function availability(r: Request, s: Response) { const gender = typeof r.query.gender === 'string' ? r.query.gender : undefined; const roomType = typeof r.query.roomType === 'string' ? r.query.roomType : undefined; ok(s, 'Hostel availability loaded', await service.hostelAvailability(gender, roomType)); }
export async function bulkBeds(r: Request, s: Response) { const body = z.object({ count: z.number().int().positive().max(500) }).strict().parse(r.body); ok(s, 'Hostel beds generated', await service.generateBeds(id.parse(r.params.roomId), body.count, actor(r)), {}, 201); }
export async function occupancy(_r: Request, s: Response) { ok(s, 'Hostel occupancy loaded', await service.occupancyReport()); }
export async function promoteWaitlist(r: Request, s: Response) { ok(s, 'Hostel waitlist promotion completed', await service.promoteWaitlistForBed(id.parse(r.params.bedId))); }
export async function selfTransport(r: Request, s: Response) { ok(s, 'Transport self service loaded', await service.transportClearance(r.authenticatedUser!.id)); }
export async function subscribeSelf(r: Request, s: Response) { const body = subscription.omit({ personType: true }).parse(r.body); const personType = r.authenticatedRole?.name === 'STUDENT' ? 'STUDENT' : 'STAFF'; ok(s, 'Transport subscription request processed', await service.requestTransportSubscription({ ...body, personType, studentUserId: personType === 'STUDENT' ? r.authenticatedUser!.id : undefined, actorId: r.authenticatedUser!.id }), {}, 201); }
export async function listTransportRequests(r: Request, s: Response) { const q = list.parse(r.query); ok(s, 'Transport requests loaded', await service.listResource('transportRequests', q.page, q.pageSize, q.q)); }
const requestDecision = z.object({ decision: z.enum(['APPROVE', 'REJECT']), reason: z.string().trim().max(2000).nullable().optional() }).strict();
export async function decideTransportRequest(r: Request, s: Response) { const body = requestDecision.parse(r.body); ok(s, 'Transport request decided', await service.decideTransportRequest(id.parse(r.params.id), body.decision, body.reason ?? null, actor(r))); }
export async function transportReports(_r: Request, s: Response) { ok(s, 'Transport reports loaded', await service.transportReports()); }
