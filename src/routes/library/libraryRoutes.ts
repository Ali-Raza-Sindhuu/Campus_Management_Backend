import { Router, type NextFunction, type Request, type Response } from 'express';
import { QueryTypes } from 'sequelize';
import { requireAuth, requireRoles } from '../../middlewares/auth.js';
import { requirePermission } from '../../middlewares/hrPermissions.js';
import { sequelize } from '../../db/connection.js';
import * as controller from '../../controllers/library/libraryController.js';

const router = Router();
const manager = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN', 'LIBRARIAN'), requirePermission('library.manage')];
const reader = [requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN', 'LIBRARIAN'), requirePermission('library.read')];
const student = [requireAuth, requireRoles('STUDENT')];

async function requireActiveStaff(request: Request, response: Response, next: NextFunction): Promise<void> {
  if (request.authenticatedRole?.name === 'STUDENT') {
    response.status(403).json({ success: false, message: 'Staff library access is not available to students', errors: [] });
    return;
  }
  const rows = await sequelize.query<{ id: number }>(
    "SELECT id FROM hr_employees WHERE user_id=:userId AND status='ACTIVE' LIMIT 1",
    { replacements: { userId: request.authenticatedUser?.id }, type: QueryTypes.SELECT },
  );
  if (!rows[0]) {
    response.status(403).json({ success: false, message: 'An active HR employee account is required', errors: [] });
    return;
  }
  next();
}

const staff = [requireAuth, requireActiveStaff];

router.get('/public/library/titles', controller.publicCatalogue);

router.get('/admin/library/categories', ...reader, controller.listCategories);
router.post('/admin/library/categories', ...manager, controller.createCategory);
router.patch('/admin/library/categories/:id', ...manager, controller.updateCategory);
router.delete('/admin/library/categories/:id', ...manager, controller.deleteCategory);

router.get('/admin/library/titles', ...reader, controller.listTitles);
router.post('/admin/library/titles', ...manager, controller.createTitle);
router.get('/admin/library/titles/:id', ...reader, controller.getTitle);
router.patch('/admin/library/titles/:id', ...manager, controller.updateTitle);
router.delete('/admin/library/titles/:id', ...manager, controller.deleteTitle);

router.get('/admin/library/copies', ...reader, controller.listCopies);
router.post('/admin/library/copies', ...manager, controller.createCopy);
router.patch('/admin/library/copies/:id', ...manager, controller.updateCopy);
router.delete('/admin/library/copies/:id', ...manager, controller.deleteCopy);

router.get('/admin/library/members', ...reader, controller.listMembers);
router.post('/admin/library/members', ...manager, controller.createMember);
router.patch('/admin/library/members/:memberId/status', ...manager, controller.updateMemberStatus);
router.get('/admin/library/settings', ...reader, controller.getSettings);
router.put('/admin/library/settings/:memberType', ...manager, controller.saveSettings);

router.post('/admin/library/loans/issue', ...manager, controller.issueCopy);
router.post('/admin/library/loans/:loanId/return', ...manager, controller.returnLoan);
router.post('/admin/library/loans/:loanId/renew', ...manager, controller.renewLoan);

router.get('/admin/library/reports/overdue', ...reader, controller.overdueReport);
router.get('/admin/library/reports/most-borrowed', ...reader, controller.mostBorrowed);
router.get('/admin/library/reports/members/:memberId/history', ...reader, controller.memberHistory);
router.get('/admin/library/reports/fines-summary', ...reader, controller.finesSummary);
router.get('/admin/library/clearance/:studentId', ...reader, controller.studentClearance);
router.post('/admin/library/jobs/accrue-fines', ...manager, controller.accrueFines);
router.post('/admin/library/jobs/expire-holds', ...manager, controller.expireHolds);

router.get('/admin/courses/:courseId/library/reading-list', ...reader, controller.getReadingList);
router.post('/admin/courses/:courseId/library/reading-list', ...manager, controller.addReadingListItem);
router.delete('/admin/courses/:courseId/library/reading-list/:itemId', ...manager, controller.removeReadingListItem);

router.get('/student/library/catalogue', ...student, controller.studentCatalogue);
router.get('/student/library/loans', ...student, controller.selfLoans);
router.get('/student/library/reservations', ...student, controller.selfReservations);
router.post('/student/library/reservations', ...student, controller.reserveTitle);
router.delete('/student/library/reservations/:reservationId', ...student, controller.cancelReservation);
router.get('/student/library/fines', ...student, controller.selfFines);
router.post('/student/library/loans/:loanId/renew', ...student, controller.selfRenew);

router.get('/staff/library/catalogue', ...staff, controller.studentCatalogue);
router.get('/staff/library/loans', ...staff, controller.selfLoans);
router.get('/staff/library/reservations', ...staff, controller.selfReservations);
router.post('/staff/library/reservations', ...staff, controller.reserveTitle);
router.delete('/staff/library/reservations/:reservationId', ...staff, controller.cancelReservation);
router.get('/staff/library/fines', ...staff, controller.selfFines);
router.post('/staff/library/loans/:loanId/renew', ...staff, controller.selfRenew);

export default router;
