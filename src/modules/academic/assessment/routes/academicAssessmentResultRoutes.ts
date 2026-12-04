import { Router } from 'express';
import multer from 'multer';
import { config } from '../../../../config/env.js';
import { requireActiveEmployee, requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { createComponent, updateComponent, deleteComponent, listComponents, listRoster, listSectionResults, listResultApprovalQueue, searchStudents, listAmendments, enterMarks, enterTeacherMarks, importMarks, computeResults, transitionResult, getTranscript, getDegreeAudit, requestAmendment, decideAmendment } from '../controllers/academicAssessmentResultController.js';
const router = Router();
router.use(requireAuth);
const marksImportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Math.min(config.uploads.maxFileSize, 5 * 1024 * 1024), files: 1 },
  fileFilter: (_request, file, callback) => {
    const csvMimeTypes = ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'];
    if (file.originalname.toLowerCase().endsWith('.csv') && csvMimeTypes.includes(file.mimetype)) {
      callback(null, true);
      return;
    }
    callback(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
  },
});
router.get('/admin/academic/sections/:sectionId/assessment-components', requirePermission('academic.result.view'), listComponents);
router.get('/admin/academic/sections/:sectionId/roster', requirePermission('academic.result.view'), listRoster);
router.get('/admin/academic/sections/:sectionId/results', requirePermission('academic.result.view'), listSectionResults);
router.get('/admin/academic/result-approval-queue', requirePermission('academic.result.view'), listResultApprovalQueue);
router.get('/admin/academic/students/search', requirePermission('academic.transcript.view'), searchStudents);
router.post('/admin/academic/sections/:sectionId/assessment-components', requirePermission('academic.result.create'), createComponent);
router.patch('/admin/academic/assessment-components/:componentId', requirePermission('academic.result.update'), updateComponent);
router.delete('/admin/academic/assessment-components/:componentId', requirePermission('academic.result.delete'), deleteComponent);
router.post('/admin/academic/assessment-components/:componentId/marks', requirePermission('academic.result.create'), enterMarks);
router.post('/teacher/academic/assessment-components/:componentId/marks', requireRoles('TEACHER'), requireActiveEmployee, enterTeacherMarks);
router.post('/admin/academic/assessment-components/:componentId/marks/import', requirePermission('academic.result.create'), marksImportUpload.single('file'), importMarks);
router.post('/admin/academic/sections/:sectionId/results/compute', requirePermission('academic.result.create'), computeResults);
router.post('/admin/academic/results/:resultId/transition', requirePermission('academic.result_approval.approve'), transitionResult);
router.get('/admin/academic/result-amendments', requirePermission('academic.result_approval.approve'), listAmendments);
router.post('/academic/results/:resultId/amendments', requirePermission('academic.result.create'), requestAmendment);
router.post('/admin/academic/result-amendments/:amendmentId/decide', requirePermission('academic.result_approval.approve'), decideAmendment);
router.get('/academic/students/:studentId/transcript', requirePermission('academic.transcript.view'), getTranscript);
router.get('/academic/students/:studentId/degree-audit', requirePermission('academic.result.view'), getDegreeAudit);
router.get('/teacher/sections/:sectionId/roster', requireRoles('TEACHER'), requireActiveEmployee, listRoster);
export default router;
