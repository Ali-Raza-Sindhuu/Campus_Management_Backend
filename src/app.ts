import cors from 'cors';
import { ForeignKeyConstraintError, UniqueConstraintError } from 'sequelize';
import { ZodError } from 'zod';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { config } from './config/env.js';
import { isDatabaseReady } from './db/connection.js';
import authRoutes from './modules/auth/index.js';
import academicRoutes from './modules/academic/index.js';
import admissionsRoutes from './modules/admissions/index.js';
import applicantAuthRoutes from './modules/admissions/applications/routes/applicantAuthRoutes.js';
import applicantApplicationRoutes from './modules/admissions/applications/routes/applicantApplicationRoutes.js';
import applicantExperienceRoutes from './modules/admissions/applications/routes/applicantExperienceRoutes.js';
import examinationRoutes from './modules/examination/index.js';
import hrRoutes, { HrError } from './modules/hr/index.js';
import accessControlRoutes from './routes/accessControlRoutes.js';
import { logger } from './lib/logger.js';
import { ConflictError, ForbiddenError, NotFoundError } from './lib/errors.js';
import contentRoutes from './routes/contentRoutes.js';
import { idempotency } from './middlewares/idempotency.js';
import libraryRoutes from './routes/library/libraryRoutes.js';
import financeRoutes from './modules/finance/index.js';
import operationsRoutes from './routes/operationsRoutes.js';
import guardianPortalRoutes from './modules/admissions/student-records/routes/guardianPortalRoutes.js';

const app = express();

app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
app.use(cors({ origin: config.frontendOrigin, credentials: true }));
app.use(cookieParser());
app.use((request, response, next) => {
  const origin = request.get('origin');
  const hasSession = Boolean(request.cookies?.campus_session || request.cookies?.admission_session || request.cookies?.applicant_session);
  const fetchSite = request.get('sec-fetch-site');
  if (hasSession && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && origin !== config.frontendOrigin && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    response.status(403).json({ success: false, message: 'Request origin is not allowed', errors: [] });
    return;
  }
  next();
});
app.use(express.json({ limit: '1mb' }));

const requestLogger: RequestHandler = (request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => {
    logger.info(`${request.method} ${request.path} ${response.statusCode} ${Date.now() - startedAt}ms`);
  });
  next();
};

app.use(requestLogger);
app.use(idempotency);

app.get('/api/v1/health', (_request, response) => {
  response.status(200).json({
    success: true,
    message: 'Backend is running successfully',
    data: {
      service: 'University CMS API',
      status: 'healthy',
      environment: config.nodeEnv,
      version: config.apiVersion,
      timestamp: new Date().toISOString(),
    },
  });
});

app.get('/api/v1/health/ready', (_request, response) => {
  if (!isDatabaseReady()) {
    response.status(503).json({ success: false, message: 'Database is not ready', data: { service: 'University CMS API', status: 'not_ready', environment: config.nodeEnv, version: config.apiVersion, timestamp: new Date().toISOString() }, errors: [] });
    return;
  }
  response.status(200).json({
    success: true,
    message: 'Backend is ready to serve requests',
    data: {
      service: 'University CMS API',
      status: 'ready',
      environment: config.nodeEnv,
      version: config.apiVersion,
      timestamp: new Date().toISOString(),
    },
  });
});

app.use('/api/v1', hrRoutes);
app.use('/api/v1', contentRoutes);
app.use('/api/v1', accessControlRoutes);
app.use('/api/v1', applicantAuthRoutes);
app.use('/api/v1', applicantApplicationRoutes);
app.use('/api/v1', applicantExperienceRoutes);
app.use('/api/v1', admissionsRoutes);
app.use('/api/v1', authRoutes);
app.use('/api/v1', academicRoutes);
app.use('/api/v1', examinationRoutes);
app.use('/api/v1', libraryRoutes);
app.use('/api/v1', financeRoutes);
app.use('/api/v1', operationsRoutes);
app.use('/api/v1', guardianPortalRoutes);

app.use('/api', hrRoutes);
app.use('/api', contentRoutes);
app.use('/api', accessControlRoutes);
app.use('/api', admissionsRoutes);
app.use('/api', authRoutes);
app.use('/api', academicRoutes);
app.use('/api', examinationRoutes);
app.use('/api', libraryRoutes);
app.use('/api', financeRoutes);
app.use('/api', operationsRoutes);

app.use((_request, response) => {
  response.status(404).json({ success: false, message: 'Route not found' });
});

const errorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    response.status(status).json({ success: false, message: status === 413 ? 'Uploaded file exceeds the configured size limit' : 'Invalid file upload', errors: [] });
    return;
  }
  if (error instanceof UniqueConstraintError) {
    response.status(409).json({ success: false, message: 'A record with the same unique value (such as a code) already exists', errors: [] });
    return;
  }
  if (error instanceof ForeignKeyConstraintError) {
    response.status(409).json({ success: false, message: 'The record is still referenced by other records, or refers to a record that does not exist', errors: [] });
    return;
  }
  if (error instanceof ZodError) {
    response.status(422).json({ success: false, message: 'Validation failed', errors: error.issues });
    return;
  }
  if (error instanceof ConflictError || error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof HrError) {
    response.status(error.status).json({ success: false, message: error.message, errors: 'errors' in error ? error.errors : [] });
    return;
  }
  logger.error('Unhandled API error.', {
    name: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : String(error),
    parent: error && typeof error === 'object' && 'parent' in error ? String((error as { parent?: unknown }).parent) : undefined,
  });
  response.status(500).json({ success: false, message: 'Internal server error' });
};

app.use(errorHandler);

export default app;
