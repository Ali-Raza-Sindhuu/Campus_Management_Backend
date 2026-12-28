import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config/env.js';
import { isDatabaseReady } from './db/connection.js';
import { errorHandler, notFoundHandler } from './shared/errors/errorHandler.js';
import { publicReadLimiter } from './shared/http/rateLimits.js';
import { logger } from './shared/lib/logger.js';
import * as settings from './modules/settings/index.js';
import * as academic from './modules/academic/index.js';
import * as campus from './modules/campus/index.js';
import * as content from './modules/content/index.js';
import * as admissions from './modules/admissions/index.js';
import * as students from './modules/students/index.js';
import * as registration from './modules/registration/index.js';
import * as exams from './modules/exams/index.js';
import * as teaching from './modules/teaching/index.js';
import * as finance from './modules/finance/index.js';
import * as hr from './modules/hr/index.js';
import * as library from './modules/library/index.js';
import * as hostel from './modules/hostel/index.js';
import * as transport from './modules/transport/index.js';
import * as comms from './modules/comms/index.js';
import * as identity from './modules/identity/index.js';
import * as reports from './modules/reports/index.js';
import * as manual from './modules/manual/index.js';

export const app = express();

app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
app.use(cors({ origin: config.frontendOrigins, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
// CSRF defence in depth (docs/03 §7): cookie sessions are SameSite=Lax, and state-changing requests that carry
// a browser Origin header must come from an allowed frontend origin.
app.use((request, response, next) => {
  const origin = request.get('origin');
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || !origin || config.frontendOrigins.includes(origin)) return next();
  response.status(403).json({ success: false, code: 'ORIGIN_NOT_ALLOWED', message: 'This request came from a site that is not allowed.', errors: [] });
});
app.use((request, _response, next) => {
  request.id = randomUUID();
  next();
});
app.use((request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => logger.info(`${request.method} ${request.originalUrl} ${response.statusCode} ${Date.now() - startedAt}ms`));
  next();
});
app.use('/media', express.static(path.resolve(config.storage.publicDirectory), {
  dotfiles: 'deny',
  index: false,
  immutable: true,
  maxAge: '1y',
}));

app.get('/api/v1/health', (_request, response) => {
  response.json({ success: true, data: { status: 'healthy', environment: config.nodeEnv, timestamp: new Date().toISOString() } });
});
app.get('/api/v1/health/ready', (_request, response) => {
  const ready = isDatabaseReady();
  response.status(ready ? 200 : 503).json({ success: ready, data: { status: ready ? 'ready' : 'not_ready' } });
});

// Public namespace — docs/03-API_AND_ACCESS_CONTROL.md §5.3
const publicApi = express.Router();
publicApi.use(publicReadLimiter);
for (const module of [settings, academic, campus, content, admissions, finance, hr, library, hostel, transport, students]) publicApi.use(module.publicRouter);
app.use('/api/v1/public', publicApi);

// Member authentication — docs/03 §1 and docs/01 §3
app.use('/api/v1/auth', identity.authRouter);

// Applicants — their own cookie and accounts, docs/03 §5.4
app.use('/api/v1/applicant', admissions.applicantRouter);

// Admin namespace — every route needs a session in the admin portal; permissions are checked per route.
const adminApi = express.Router();
adminApi.use(identity.requireSession(), identity.requirePortal('admin'));
adminApi.use(reports.adminRouter);
adminApi.use(manual.adminRouter);
adminApi.use(academic.adminRouter);
adminApi.use(admissions.adminRouter);
adminApi.use(students.adminRouter);
adminApi.use(registration.adminRouter);
adminApi.use(exams.adminRouter);
adminApi.use(finance.adminRouter);
adminApi.use(hr.adminRouter);
adminApi.use(campus.adminRouter);
adminApi.use(content.adminRouter);
adminApi.use(settings.adminRouter);
adminApi.use(library.adminRouter);
adminApi.use(hostel.adminRouter);
adminApi.use(transport.adminRouter);
adminApi.use(comms.adminRouter);
adminApi.use(identity.securityRouter);
app.use('/api/v1/admin', adminApi);

app.use('/api/v1/student', students.studentRouter, finance.studentRouter, registration.studentRouter, exams.studentRouter, teaching.studentRouter, library.studentRouter, hostel.studentRouter, transport.studentRouter, comms.studentRouter);
app.use('/api/v1/teacher', teaching.teacherRouter, hr.teacherRouter, library.teacherRouter, comms.teacherRouter);

// One-domain hosting (docs/05 option B): serve the built React app; every non-API path falls back to index.html.
if (config.frontendDirectory) {
  const root = path.resolve(config.frontendDirectory);
  if (!existsSync(path.join(root, 'index.html'))) logger.warn(`SERVE_FRONTEND_DIR has no index.html: ${root}`);
  app.use(express.static(root, { index: false, dotfiles: 'ignore', maxAge: '1y', immutable: true }));
  app.get(/^(?!\/api\/|\/media\/).*/, (_request, response) => response.set('Cache-Control', 'no-cache').sendFile(path.join(root, 'index.html')));
}

app.use(notFoundHandler);
app.use(errorHandler);
