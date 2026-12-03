import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { config } from '../../../../config/env.js';
import { requireAuth } from '../../../../middlewares/auth.js';
import { enforcePasswordChange } from '../../../../middlewares/enforcePasswordChange.js';
import { requirePermission } from '../../../../middlewares/hrPermissions.js';
import { captureLead, events, getOffering, listOfferings, publicDetail, publicList, publicShortCourseDetail, publicShortCourseList, saveOffering, transitionOffering } from '../controllers/academicPublishingController.js';
import {
  archiveCatalogPageController,
  catalogPagePreviewController,
  catalogPageSlugAvailableController,
  createCatalogPageController,
  deleteCatalogPageBannerController,
  deleteCatalogPageController,
  getCatalogPageController,
  listCatalogPagesController,
  missingCatalogPagesController,
  previewCatalogPageBannerController,
  publishCatalogPageController,
  publicCatalogBannerController,
  unpublishCatalogPageController,
  updateCatalogPageController,
  uploadCatalogPageBannerController,
} from '../controllers/catalogPageController.js';
const router = Router();
const publicCatalogLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false });
const catalogPageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.uploads.maxFileSize, files: 1 },
  fileFilter: (_request, file, callback) => callback(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});

router.get('/public/catalog/banners/:publicRef', publicCatalogLimit, publicCatalogBannerController);
router.get('/public/programs', publicCatalogLimit, publicList);
router.get('/public/programs/:slug', publicCatalogLimit, publicDetail);
router.get('/public/short-courses', publicCatalogLimit, publicShortCourseList);
router.get('/public/short-courses/:slug', publicCatalogLimit, publicShortCourseDetail);
router.post('/public/program-leads', publicCatalogLimit, captureLead);
const admin = [requireAuth, enforcePasswordChange] as const;
router.get('/admin/academic/program-offerings', ...admin, requirePermission('academic.program_offering.view'), listOfferings);
router.get('/admin/academic/program-offerings/:id', ...admin, requirePermission('academic.program_offering.view'), getOffering);
router.post('/admin/academic/program-offerings', ...admin, requirePermission('academic.program_offering.create'), saveOffering);
router.patch('/admin/academic/program-offerings/:id', ...admin, requirePermission('academic.program_offering.update'), saveOffering);
router.post('/admin/academic/program-offerings/:id/transition', ...admin, requirePermission('academic.program_offering.update'), transitionOffering);
router.get('/admin/academic/program-offerings/:id/events', ...admin, requirePermission('academic.program_offering.view'), events);

router.get('/admin/academic/catalog-pages', ...admin, requirePermission('academic.catalog_page.view'), listCatalogPagesController);
router.get('/admin/academic/catalog-pages/slug-available', ...admin, requirePermission('academic.catalog_page.view'), catalogPageSlugAvailableController);
router.get('/admin/academic/catalog-pages/missing', ...admin, requirePermission('academic.catalog_page.view'), missingCatalogPagesController);
router.post('/admin/academic/catalog-pages', ...admin, requirePermission('academic.catalog_page.create'), createCatalogPageController);
router.get('/admin/academic/catalog-pages/:id/preview/banner', ...admin, requirePermission('academic.catalog_page.view'), previewCatalogPageBannerController);
router.post('/admin/academic/catalog-pages/:id/banner', ...admin, requirePermission('academic.catalog_page.update'), catalogPageUpload.single('file'), uploadCatalogPageBannerController);
router.delete('/admin/academic/catalog-pages/:id/banner', ...admin, requirePermission('academic.catalog_page.update'), deleteCatalogPageBannerController);
router.get('/admin/academic/catalog-pages/:id/preview', ...admin, requirePermission('academic.catalog_page.view'), catalogPagePreviewController);
router.post('/admin/academic/catalog-pages/:id/publish', ...admin, requirePermission('academic.catalog_page.publish'), publishCatalogPageController);
router.post('/admin/academic/catalog-pages/:id/unpublish', ...admin, requirePermission('academic.catalog_page.publish'), unpublishCatalogPageController);
router.post('/admin/academic/catalog-pages/:id/archive', ...admin, requirePermission('academic.catalog_page.publish'), archiveCatalogPageController);
router.get('/admin/academic/catalog-pages/:id', ...admin, requirePermission('academic.catalog_page.view'), getCatalogPageController);
router.patch('/admin/academic/catalog-pages/:id', ...admin, requirePermission('academic.catalog_page.update'), updateCatalogPageController);
router.delete('/admin/academic/catalog-pages/:id', ...admin, requirePermission('academic.catalog_page.delete'), deleteCatalogPageController);
export default router;
