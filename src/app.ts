import cors from 'cors';
import { ForeignKeyConstraintError, UniqueConstraintError } from 'sequelize';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { config } from './config/env.js';
import { isDatabaseReady } from './db/connection.js';
import authRoutes from './routes/authRoutes.js';
import academicRoutes from './routes/academicRoutes.js';
import admissionRoutes from './routes/admissionRoutes.js';
import admissionManagementRoutes from './routes/admissionManagementRoutes.js';
import admissionConfigRoutes from './routes/admissionConfigRoutes.js';
import admissionWorkflowRoutes from './routes/admissionWorkflowRoutes.js';
import admissionFineRoutes from './routes/admissionFineRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import courseRegistrationRoutes from './routes/courseRegistrationRoutes.js';
import studentAcademicRoutes from './routes/studentAcademicRoutes.js';
import hrRoutes from './routes/hrRoutes.js';
import accessControlRoutes from './routes/accessControlRoutes.js';
import adminModuleWorkspaceRoutes from './routes/adminModuleWorkspaceRoutes.js';

const app = express();

app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
app.use(cors({ origin: config.frontendOrigin, credentials: true }));
app.use((request, response, next) => {
  const origin = request.get('origin');
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) && origin && origin !== config.frontendOrigin) {
    response.status(403).json({ success: false, message: 'Request origin is not allowed', errors: [] });
    return;
  }
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const requestLogger: RequestHandler = (request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => {
    console.log(`${request.method} ${request.path} ${response.statusCode} ${Date.now() - startedAt}ms`);
  });
  next();
};

app.use(requestLogger);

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
app.use('/api/v1', accessControlRoutes);
app.use('/api/v1', adminModuleWorkspaceRoutes);
app.use('/api/v1', authRoutes);
app.use('/api/v1', academicRoutes);
app.use('/api/v1', admissionConfigRoutes);
app.use('/api/v1', admissionWorkflowRoutes);
app.use('/api/v1', admissionFineRoutes);
app.use('/api/v1', admissionManagementRoutes);
app.use('/api/v1', admissionRoutes);
app.use('/api/v1', adminRoutes);
app.use('/api/v1', courseRegistrationRoutes);
app.use('/api/v1', studentAcademicRoutes);

app.use('/api', hrRoutes);
app.use('/api', accessControlRoutes);
app.use('/api', adminModuleWorkspaceRoutes);
app.use('/api', authRoutes);
app.use('/api', academicRoutes);
app.use('/api', admissionConfigRoutes);
app.use('/api', admissionWorkflowRoutes);
app.use('/api', admissionFineRoutes);
app.use('/api', admissionManagementRoutes);
app.use('/api', admissionRoutes);
app.use('/api', adminRoutes);
app.use('/api', courseRegistrationRoutes);
app.use('/api', studentAcademicRoutes);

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
  console.error('Unhandled API error.', {
    name: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof Error ? error.message : String(error),
    parent: error && typeof error === 'object' && 'parent' in error ? String((error as { parent?: unknown }).parent) : undefined,
  });
  response.status(500).json({ success: false, message: 'Internal server error' });
};

app.use(errorHandler);

export default app;
