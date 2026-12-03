import { Router } from 'express';
import multer from 'multer';
import { config } from '../../../../config/env.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { createComponent, updateComponent, deleteComponent, listComponents, enterMarks, importMarks, computeResults, transitionResult, getTranscript, getDegreeAudit, requestAmendment, decideAmendment } from '../controllers/academicAssessmentResultController.js';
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
router.post('/admin/academic/sections/:sectionId/assessment-components', requirePermission('academic.result.create'), createComponent);
router.patch('/admin/academic/assessment-components/:componentId', requirePermission('academic.result.update'), updateComponent);
router.delete('/admin/academic/assessment-components/:componentId', requirePermission('academic.result.delete'), deleteComponent);
router.post('/admin/academic/assessment-components/:componentId/marks', requirePermission('academic.result.create'), enterMarks);
router.post('/admin/academic/assessment-components/:componentId/marks/import', requirePermission('academic.result.create'), marksImportUpload.single('file'), importMarks);
router.post('/admin/academic/sections/:sectionId/results/compute', requirePermission('academic.result.create'), computeResults);
router.post('/admin/academic/results/:resultId/transition', requirePermission('academic.result_approval.approve'), transitionResult);
router.post('/academic/results/:resultId/amendments', requirePermission('academic.result.create'), requestAmendment);
router.post('/admin/academic/result-amendments/:amendmentId/decide', requirePermission('academic.result_approval.approve'), decideAmendment);
router.get('/academic/students/:studentId/transcript', requirePermission('academic.transcript.view'), getTranscript);
router.get('/academic/students/:studentId/degree-audit', requirePermission('academic.result.view'), getDegreeAudit);
export default router;
