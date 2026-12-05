import { Router } from 'express';
import { z } from 'zod';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../../db/connection.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { getPermissionsForRole, roleHasPermission } from '../../../../services/hr/permissionService.js';
import { getAdmissionDashboard } from '../services/admissionDashboardService.js';

const router = Router();
router.use('/admin/admissions', requireAuth);

router.get('/admin/admissions/dashboard', requirePermission('admission.dashboard.view'), async (request, response, next) => {
  const cycleId = z.coerce.number().int().positive().optional().safeParse(request.query.cycleId);
  if (!cycleId.success) {
    response.status(422).json({ success: false, message: 'Invalid cycleId.', errors: cycleId.error.issues });
    return;
  }
  try {
    response.json({ success: true, message: 'Admission dashboard retrieved.', data: await getAdmissionDashboard(cycleId.data) });
  } catch (error) {
    next(error);
  }
});

router.get('/admin/admissions/sidebar-badges', async (request, response, next) => {
  try {
    const role = request.authenticatedRole;
    const permissions = role ? await getPermissionsForRole(role.name) : new Set<string>();
    const badges: Record<string, number> = {};
    const queries: Array<Promise<void>> = [];
    if (roleHasPermission(permissions, 'admission.application.view')) {
      queries.push(sequelize.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM admission_applications WHERE application_status IN ('SUBMITTED','UNDER_REVIEW','NEEDS_CORRECTION')",
        { type: QueryTypes.SELECT },
      ).then((rows) => { badges.applications = Number(rows[0]?.count ?? 0); }));
    }
    if (roleHasPermission(permissions, 'admission.document.view')) {
      queries.push(sequelize.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM application_documents WHERE verification_status='PENDING'",
        { type: QueryTypes.SELECT },
      ).then((rows) => { badges.scrutiny = Number(rows[0]?.count ?? 0); }));
    }
    if (roleHasPermission(permissions, 'admission.offer.view')) {
      queries.push(sequelize.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM admission_offers WHERE status IN ('ISSUED','ACCEPTED_PENDING_FEE')",
        { type: QueryTypes.SELECT },
      ).then((rows) => { badges.offers = Number(rows[0]?.count ?? 0); }));
    }
    if (roleHasPermission(permissions, 'admission.payment.view')) {
      queries.push(sequelize.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM fee_payments WHERE status='PENDING_VERIFICATION'",
        { type: QueryTypes.SELECT },
      ).then((rows) => { badges.payments = Number(rows[0]?.count ?? 0); }));
    }
    if (roleHasPermission(permissions, 'admission.grievance.view')) {
      queries.push(sequelize.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM admission_grievances WHERE status IN ('OPEN','UNDER_REVIEW','ESCALATED')",
        { type: QueryTypes.SELECT },
      ).then((rows) => { badges.grievances = Number(rows[0]?.count ?? 0); }));
    }
    await Promise.all(queries);
    response.json({ success: true, message: 'Admission sidebar badges retrieved.', data: badges });
  } catch (error) {
    next(error);
  }
});

export default router;
