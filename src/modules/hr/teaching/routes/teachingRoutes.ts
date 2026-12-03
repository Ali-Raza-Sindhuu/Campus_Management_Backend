import { Router } from 'express';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import {
  listCompetenciesHandler,
  proposeCompetencyHandler,
  approveCompetencyHandler,
  listSectionInstructorsHandler,
  assignInstructorHandler,
  getWorkloadHandler,
  requestOverloadHandler,
  approveOverloadHandler,
  listSupervisionsHandler,
  createSupervisionHandler,
  getUnassignedSectionsHandler,
} from '../controllers/teachingController.js';

const router = Router();

// Competencies
router.get('/admin/hr/employees/:id/competencies', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.read'), listCompetenciesHandler);
router.post('/admin/hr/employees/:id/competencies', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.assign'), proposeCompetencyHandler);
router.post('/admin/hr/competencies/:competencyId/approve', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.assign'), approveCompetencyHandler);

// Teaching Assignments
router.get('/admin/hr/teaching/sections/instructors', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.read'), listSectionInstructorsHandler);
router.post('/admin/hr/teaching/sections/assign', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.assign'), assignInstructorHandler);
router.get('/admin/hr/teaching/sections/unassigned', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.read'), getUnassignedSectionsHandler);

// Workload & Overload
router.get('/admin/hr/teaching/workload', requireAuth, enforcePasswordChange, requirePermission('hr.workload.read'), getWorkloadHandler);
router.post('/admin/hr/teaching/overload/request', requireAuth, enforcePasswordChange, requirePermission('hr.teaching.assign'), requestOverloadHandler);
router.post('/admin/hr/teaching/overload/:id/approve', requireAuth, enforcePasswordChange, requirePermission('hr.overload.approve'), approveOverloadHandler);

// Supervisions
router.get('/admin/hr/teaching/supervisions', requireAuth, enforcePasswordChange, requirePermission('hr.supervision.manage'), listSupervisionsHandler);
router.post('/admin/hr/teaching/supervisions', requireAuth, enforcePasswordChange, requirePermission('hr.supervision.manage'), createSupervisionHandler);

export default router;
