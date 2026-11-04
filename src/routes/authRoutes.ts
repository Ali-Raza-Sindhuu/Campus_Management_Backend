import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { adminLogin, currentUser, logout, studentLogin, studentRegister, updateStudentProfile } from '../controllers/authController.js';
import { requireAuth, requireRoles } from '../middlewares/auth.js';

const router = Router();
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
router.post('/admin/login', loginLimit, adminLogin);
router.post('/admin/auth/login', loginLimit, adminLogin);
router.post('/student/register', studentRegister);
router.post('/student/login', loginLimit, studentLogin);
router.post('/logout', logout);
router.post('/admin/auth/logout', logout);
router.get('/me', requireAuth, currentUser);
router.get('/admin/me', requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN'), currentUser);
router.get('/admin/auth/me', requireAuth, requireRoles('SUPER_ADMIN', 'ADMIN'), currentUser);
router.get('/student/me', requireAuth, requireRoles('STUDENT'), currentUser);
router.patch('/student/me', requireAuth, requireRoles('STUDENT'), updateStudentProfile);
export default router;
