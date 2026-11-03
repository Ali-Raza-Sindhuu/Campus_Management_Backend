import { Router } from 'express';
import multer from 'multer';
import { adminApplicationAction, adminApplications, applicationOptions, getStudentApplication, listStudentApplications, recordPayment, saveDraft, submitApplication, uploadDocument } from '../controllers/admissionController.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';
import { config } from '../config/env.js';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.uploads.maxFileSize }, fileFilter: (_request, file, callback) => callback(null, ['application/pdf', 'image/jpeg', 'image/png'].includes(file.mimetype)) });
router.get('/student/admission/options', requireAuth, requireRoles('STUDENT'), applicationOptions);
router.get('/student/applications', requireAuth, requireRoles('STUDENT'), listStudentApplications);
router.get('/student/applications/:id', requireAuth, requireRoles('STUDENT'), getStudentApplication);
router.post('/student/applications/draft', requireAuth, requireRoles('STUDENT'), saveDraft);
router.post('/student/applications/:id/documents', requireAuth, requireRoles('STUDENT'), upload.single('file'), uploadDocument);
router.post('/student/applications/:id/submit', requireAuth, requireRoles('STUDENT'), submitApplication);
router.post('/student/applications/:id/payments', requireAuth, requireRoles('STUDENT'), recordPayment);
router.get('/admin/admissions/applications', requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN'), adminApplications);
router.post('/admin/admissions/applications/:id/:action', requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN'), adminApplicationAction);
export default router;
