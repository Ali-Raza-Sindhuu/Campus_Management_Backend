import { Router } from 'express';
import { z } from 'zod';
import { created, handle, ok, paginated } from '../../shared/http/response.js';
import { notFound } from '../../shared/errors/AppError.js';
import { paginationSchema } from '../../shared/http/query.js';
import { honeypot, publicFormLimiter } from '../../shared/http/rateLimits.js';
import { insertRow } from '../../shared/db/query.js';
import { getInstitution, getSettings } from '../settings/index.js';
import { getCatalogueStats, listFaculties, listPrograms } from '../academic/index.js';
import { getCampusStats, listPublicBuildings } from '../campus/index.js';
import { listOpenCycles } from '../admissions/index.js';
import * as content from './content.service.js';
import { websiteRouter } from './admin.routes.js';

export const adminRouter = websiteRouter;

const slug = z.string().trim().min(1).max(160).regex(/^[a-z0-9-]+$/);

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Enter your full name').max(150),
  email: z.email('Enter a valid email address').max(190),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  subject: z.string().trim().min(3, 'Enter a subject').max(190),
  message: z.string().trim().min(10, 'Message should be at least 10 characters').max(4000),

});

export const publicRouter = Router();

publicRouter.get('/home', handle(async (_request, response) => {
  const [institution, settings, banners, faculties, featuredPrograms, news, events, notices, testimonials, buildings, cycles, catalogueStats, campusStats] = await Promise.all([
    getInstitution(),
    getSettings(['public.stats', 'public.home.highlights']),
    content.listBanners('home_hero'),
    listFaculties(),
    listPrograms({ featured: true }),
    content.listPosts({ type: 'news', page: 1, pageSize: 3 }),
    content.listPosts({ type: 'event', scope: 'upcoming', page: 1, pageSize: 4 }),
    content.listPosts({ type: 'notice', page: 1, pageSize: 3 }),
    content.listTestimonials(),
    listPublicBuildings(),
    listOpenCycles(),
    getCatalogueStats(),
    getCampusStats(),
  ]);
  ok(response, {
    institution,
    banners,
    stats: { ...(settings['public.stats'] ?? {}), ...catalogueStats, ...campusStats },
    highlights: settings['public.home.highlights'] ?? [],
    faculties,
    featuredPrograms,
    news: news.rows,
    events: events.rows,
    notices: notices.rows,
    testimonials,
    buildings: buildings.filter((building) => building.status === 'active').slice(0, 6),
    openCycle: cycles[0] ? { code: cycles[0].code, name: cycles[0].name, closesAt: cycles[0].closesAt, testDate: cycles[0].testDate, programCount: cycles[0].programs.length } : null,
  });
}));

publicRouter.get('/posts', handle(async (request, response) => {
  const query = paginationSchema.extend({
    type: z.enum(['news', 'event', 'notice']).optional(),
    scope: z.enum(['upcoming', 'past']).optional(),
  }).parse(request.query);
  paginated(response, await content.listPosts(query), query);
}));

publicRouter.get('/posts/:slug', handle(async (request, response) => {
  const post = await content.getPost(slug.parse(request.params.slug));
  if (!post) throw notFound('This article is not available');
  ok(response, post);
}));

publicRouter.get('/pages/:slug', handle(async (request, response) => {
  const page = await content.getPage(slug.parse(request.params.slug));
  if (!page) throw notFound('Page not found');
  ok(response, page);
}));

publicRouter.get('/faqs', handle(async (_request, response) => ok(response, await content.listFaqs())));
publicRouter.get('/leadership', handle(async (_request, response) => ok(response, await content.listLeadership())));

publicRouter.post('/contact', publicFormLimiter, honeypot, handle(async (request, response) => {
  const message = contactSchema.parse(request.body);
  await insertRow('contact_messages', {
    name: message.name, email: message.email, phone: message.phone || null, subject: message.subject, message: message.message, status: 'new', ip: request.ip,
  });
  created(response, null, 'Thank you for getting in touch. We reply within two working days.');
}));
