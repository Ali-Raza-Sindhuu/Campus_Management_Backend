import { Router } from 'express';
import { hrErrorHandler } from '../lib/hrHttp.js';
import foundationRoutes from './hr/foundationRoutes.js';

const router = Router();

router.use(foundationRoutes);

// Error handler must be last
router.use(hrErrorHandler);

export default router;
