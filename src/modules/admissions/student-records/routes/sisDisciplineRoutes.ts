import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { getPermissionsForRole } from '../../../../services/hr/permissionService.js';
import { DisciplineError, addEvidence, addParty, appealCase, createCase, createFineCharge, createHearing, decideAppeal, decideCase, expungementPreview, getCase, listCases, requestExpungement, approveExpungement, updateCase } from '../services/disciplineService.js';

const router = Router();
const auth = [requireAuth];
const id = z.coerce.number().int().positive();
const actor = (request: Request) => request.authenticatedUser?.id ?? 0;
const fail = (response: Response, status: number, message: string, errors: unknown[] = []) => response.status(status).json({ success: false, message, errors });
const handle = (response: Response, error: unknown) => { if (error instanceof DisciplineError) return fail(response, error.status, error.message, error.errors); throw error; };
const sensitive = async (request: Request) => request.authenticatedRole ? (await getPermissionsForRole(request.authenticatedRole.name)).has('sis.discipline.view_sensitive') : false;

const caseBody = z.object({ studentUserId: id, incidentDate: z.string().date(), incidentPlace: z.string().trim().max(255).nullable().optional(), category: z.string().trim().min(1).max(100), description: z.string().trim().min(1).max(20000), severity: z.enum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']).optional(), sourceModule: z.string().trim().max(80).nullable().optional(), sourceReference: z.string().max(190).nullable().optional() }).strict();
const sanctions = z.array(z.object({ sanction: z.enum(['WARNING', 'FINE', 'COMMUNITY_SERVICE', 'SUSPENSION', 'EXPULSION', 'NO_ACTION']), amount: z.number().positive().nullable().optional(), days: z.number().int().positive().nullable().optional(), notes: z.string().max(4000).nullable().optional() }).strict()).min(1).max(10);

router.get('/admin/sis/discipline/cases', ...auth, requirePermission('sis.discipline.view'), async (request, response) => {
  const parsed = z.object({ studentUserId: id.optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) }).safeParse(request.query);
  if (!parsed.success) return fail(response, 422, 'Invalid discipline case filters', parsed.error.issues);
  try { const result = await listCases(parsed.data.studentUserId, await sensitive(request), parsed.data.page, parsed.data.pageSize); return response.json({ success: true, message: 'Discipline cases retrieved', data: result.rows, meta: { page: parsed.data.page, pageSize: parsed.data.pageSize, total: result.count } }); } catch (error) { return handle(response, error); }
});
router.get('/admin/sis/discipline/cases/:caseId', ...auth, requirePermission('sis.discipline.view'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); if (!caseId.success) return fail(response, 422, 'Invalid case id', caseId.error.issues);
  try { return response.json({ success: true, message: 'Discipline case retrieved', data: await getCase(caseId.data, await sensitive(request)) }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/cases', ...auth, requirePermission('sis.discipline.create'), async (request, response) => {
  const parsed = caseBody.safeParse(request.body); if (!parsed.success) return fail(response, 422, 'Invalid discipline case', parsed.error.issues);
  try { return response.status(201).json({ success: true, message: 'Discipline case created', data: await createCase({ ...parsed.data, reportedBy: actor(request), actorId: actor(request) }) }); } catch (error) { return handle(response, error); }
});
router.patch('/admin/sis/discipline/cases/:caseId', ...auth, requirePermission('sis.discipline.update'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); const parsed = caseBody.omit({ studentUserId: true }).partial().extend({ version: z.coerce.number().int().nonnegative() }).strict().safeParse(request.body);
  if (!caseId.success || !parsed.success) return fail(response, 422, 'Invalid discipline case update', [...(caseId.success ? [] : caseId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { return response.json({ success: true, message: 'Discipline case updated', data: await updateCase(caseId.data, parsed.data, actor(request)) }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/cases/:caseId/parties', ...auth, requirePermission('sis.discipline.update'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); const parsed = z.object({ personUserId: id, role: z.enum(['ACCUSED', 'COMPLAINANT', 'WITNESS']), notes: z.string().max(4000).nullable().optional() }).strict().safeParse(request.body);
  if (!caseId.success || !parsed.success) return fail(response, 422, 'Invalid discipline party', [...(caseId.success ? [] : caseId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { return response.status(201).json({ success: true, message: 'Discipline party added', data: await addParty(caseId.data, parsed.data, actor(request)) }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/cases/:caseId/evidence', ...auth, requirePermission('sis.discipline.update'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); const parsed = z.object({ documentId: id.nullable().optional(), storageKey: z.string().max(500).nullable().optional(), description: z.string().trim().min(1).max(4000) }).strict().safeParse(request.body);
  if (!caseId.success || !parsed.success) return fail(response, 422, 'Invalid discipline evidence', [...(caseId.success ? [] : caseId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { return response.status(201).json({ success: true, message: 'Discipline evidence added', data: await addEvidence(caseId.data, { ...parsed.data, uploadedBy: actor(request) }, actor(request)) }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/cases/:caseId/hearings', ...auth, requirePermission('sis.discipline.update'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); const parsed = z.object({ hearingDate: z.string().datetime(), chairUserId: id, memberUserIds: z.array(id).max(30), minutes: z.string().max(20000).nullable().optional() }).strict().safeParse(request.body);
  if (!caseId.success || !parsed.success) return fail(response, 422, 'Invalid discipline hearing', [...(caseId.success ? [] : caseId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { return response.status(201).json({ success: true, message: 'Discipline hearing scheduled', data: await createHearing(caseId.data, parsed.data, actor(request)) }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/cases/:caseId/decision', ...auth, requirePermission('sis.discipline.decide'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); const parsed = z.object({ finding: z.string().trim().min(1).max(10000), sanctions }).strict().safeParse(request.body);
  if (!caseId.success || !parsed.success) return fail(response, 422, 'Invalid discipline decision', [...(caseId.success ? [] : caseId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { const decision = await decideCase(caseId.data, { ...parsed.data, actorId: actor(request) }); const fine = parsed.data.sanctions.find((sanction) => sanction.sanction === 'FINE'); const charge = fine?.amount ? await createFineCharge(caseId.data, fine.amount) : null; return response.json({ success: true, message: 'Discipline decision recorded', data: { ...decision, financeCharge: charge } }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/cases/:caseId/appeal', ...auth, requirePermission('sis.discipline.create'), async (request, response) => {
  const caseId = id.safeParse(request.params.caseId); const parsed = z.object({ reason: z.string().trim().min(1).max(10000), panelMemberIds: z.array(id).min(2).max(30) }).strict().safeParse(request.body);
  if (!caseId.success || !parsed.success) return fail(response, 422, 'Invalid discipline appeal', [...(caseId.success ? [] : caseId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { return response.status(201).json({ success: true, message: 'Discipline appeal submitted', data: await appealCase(caseId.data, { ...parsed.data, createdBy: actor(request) }) }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/appeals/:appealId/decision', ...auth, requirePermission('sis.discipline.appeal_decide'), async (request, response) => {
  const appealId = id.safeParse(request.params.appealId); const parsed = z.object({ decision: z.string().trim().min(1).max(10000) }).strict().safeParse(request.body);
  if (!appealId.success || !parsed.success) return fail(response, 422, 'Invalid appeal decision', [...(appealId.success ? [] : appealId.error.issues), ...(parsed.success ? [] : parsed.error.issues)]);
  try { return response.json({ success: true, message: 'Appeal decision recorded', data: await decideAppeal(appealId.data, parsed.data.decision, actor(request)) }); } catch (error) { return handle(response, error); }
});
router.get('/admin/sis/discipline/expungement/preview', ...auth, requirePermission('sis.discipline.decide'), async (_request, response) => response.json({ success: true, message: 'Expungement preview generated', data: await expungementPreview() }));
router.post('/admin/sis/discipline/expungement/run', ...auth, requirePermission('sis.discipline.decide'), async (request, response) => {
  const parsed = z.object({ caseIds: z.array(id).min(1).max(1000), reason: z.string().trim().min(1).max(4000), dryRun: z.boolean().default(false) }).strict().safeParse(request.body);
  if (!parsed.success) return fail(response, 422, 'Invalid expungement request', parsed.error.issues);
  try { if (parsed.data.dryRun) return response.json({ success: true, message: 'Expungement dry run completed', data: await expungementPreview() }); const requests = []; for (const caseId of parsed.data.caseIds) requests.push(await requestExpungement(caseId, actor(request), parsed.data.reason)); return response.status(201).json({ success: true, message: 'Expungement approvals requested', data: requests }); } catch (error) { return handle(response, error); }
});
router.post('/admin/sis/discipline/expungements/:expungementId/approve', ...auth, requirePermission('sis.discipline.decide'), async (request, response) => {
  const expungementId = id.safeParse(request.params.expungementId); if (!expungementId.success) return fail(response, 422, 'Invalid expungement id', expungementId.error.issues);
  try { return response.json({ success: true, message: 'Expungement approved', data: await approveExpungement(expungementId.data, actor(request)) }); } catch (error) { return handle(response, error); }
});
export default router;
