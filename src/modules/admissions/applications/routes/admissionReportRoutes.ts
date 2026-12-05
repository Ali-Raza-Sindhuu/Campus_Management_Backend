import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  admissionReportCsv,
  runAdmissionReport,
  type AdmissionReportName,
} from '../services/admissionReportService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

const names = z.enum([
  'applications-by-program',
  'applications-by-status',
  'applications-by-source',
  'applications-by-quota',
  'funnel',
  'test-attendance-scores',
  'merit-cutoffs',
  'seat-utilization',
  'fee-collection',
  'refunds',
  'lead-pipeline',
  'reviewer-workload',
  'geography',
]);

const filtersSchema = z.object({
  cycleId: z.coerce.number().int().positive().optional(),
  programId: z.coerce.number().int().positive().optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  quotaCode: z.string().trim().max(40).optional(),
  source: z.string().trim().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
}).strict();

function sendError(response: Response, next: NextFunction, error: unknown): void {
  if (error instanceof z.ZodError) {
    response.status(422).json({ success: false, message: 'Invalid report request.', errors: error.issues });
    return;
  }
  next(error);
}

router.get('/admin/admissions/reports/:name', requirePermission('admission.report.view'), async (request, response, next) => {
  const name = names.safeParse(request.params.name);
  const filters = filtersSchema.safeParse(request.query);
  if (!name.success || !filters.success) {
    sendError(response, next, !name.success ? name.error : filters.error);
    return;
  }
  try {
    const result = await runAdmissionReport(name.data as AdmissionReportName, filters.data);
    response.json({ success: true, message: 'Admission report retrieved.', data: result });
  } catch (error) {
    sendError(response, next, error);
  }
});

router.get('/admin/admissions/reports/:name/export', requirePermission('admission.report.export'), async (request, response, next) => {
  const name = names.safeParse(request.params.name);
  const filters = filtersSchema.safeParse({ ...request.query, limit: request.query.limit ?? 5000 });
  if (!name.success || !filters.success) {
    sendError(response, next, !name.success ? name.error : filters.error);
    return;
  }
  try {
    const result = await runAdmissionReport(name.data as AdmissionReportName, filters.data);
    response.status(200).type('text/csv').attachment(`admission-${name.data}.csv`).send(admissionReportCsv(result));
  } catch (error) {
    sendError(response, next, error);
  }
});

export default router;
