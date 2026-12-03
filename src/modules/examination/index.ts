import { Router } from 'express';
import studentAcademicRoutes from './records/routes/studentAcademicRoutes.js';
import examinationResultsRoutes from './results/routes/examinationResultsRoutes.js';
import convocationRoutes from './convocation/routes/convocationRoutes.js';

const router = Router();
router.use(studentAcademicRoutes);
router.use(examinationResultsRoutes);
router.use(convocationRoutes);

export { StudentMark } from './records/models/studentAcademic.js';

export default router;
