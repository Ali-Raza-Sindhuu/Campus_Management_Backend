import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { adminLogin, adminMe, admissionLogin, admissionMe, admissionRegister, changePassword, currentUser, logout, passwordChangeRateLimit, studentLogin, studentRegister, updateAdminMe, updateStudentProfile } from '../controllers/authController.js';
import { requireAdmissionAuth, requireAuth, requireRoles } from '../../../../middlewares/auth.js';
import { ADMIN_ACCESS_ROLES } from '../../../../constants/accessControl.js';
import { getAdminAvatar, uploadAdminAvatar } from '../controllers/adminAvatarController.js';

const router = Router();
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const registrationLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });
const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => callback(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});
router.post('/admin/login', loginLimit, adminLogin);
router.post('/admin/auth/login', loginLimit, adminLogin);
router.post('/student/register', registrationLimit, studentRegister);
router.post('/student/login', loginLimit, studentLogin);
router.post('/admission/register', registrationLimit, admissionRegister);
router.post('/admission/login', loginLimit, admissionLogin);
router.post('/logout', logout);
router.post('/admin/auth/logout', logout);
router.get('/me', requireAuth, currentUser);
router.get('/admin/me', requireAuth, requireRoles(...ADMIN_ACCESS_ROLES), adminMe);
router.patch('/admin/me', requireAuth, requireRoles(...ADMIN_ACCESS_ROLES), updateAdminMe);
router.get('/admin/me/avatar', requireAuth, requireRoles(...ADMIN_ACCESS_ROLES), getAdminAvatar);
router.post('/admin/me/avatar', requireAuth, requireRoles(...ADMIN_ACCESS_ROLES), avatarUpload.single('file'), uploadAdminAvatar);
router.post('/admin/me/change-password', requireAuth, requireRoles(...ADMIN_ACCESS_ROLES), passwordChangeRateLimit, changePassword);
router.get('/admin/auth/me', requireAuth, requireRoles(...ADMIN_ACCESS_ROLES), currentUser);
router.get('/student/me', requireAuth, requireRoles('STUDENT'), currentUser);
router.post('/student/me/change-password', requireAuth, requireRoles('STUDENT'), passwordChangeRateLimit, changePassword);
router.get('/admission/me', requireAdmissionAuth, admissionMe);
router.patch('/student/me', requireAuth, requireRoles('STUDENT'), updateStudentProfile);
export default router;
