import { Router } from 'express';
import authRoutes from './accounts/routes/authRoutes.js';

const router = Router();
router.use(authRoutes);

export {
  authenticate,
  authenticateAdmission,
  createAdmissionSession,
  createSession,
  getAdmissionSessionAccountId,
  getSessionUserId,
  publicUser,
  registerAdmissionAccount,
  registerStudent,
  removeAdmissionSession,
  removeSession,
  seedSuperAdmin,
} from './accounts/services/authService.js';
export { changeUserPassword } from './accounts/services/passwordChangeService.js';
export { changePassword, initializeAdmin, passwordChangeRateLimit } from './accounts/controllers/authController.js';

export default router;
