import cors from 'cors';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config/env.js';
import { isDatabaseReady } from './db/connection.js';
import authRoutes from './routes/authRoutes.js';
import academicRoutes from './routes/academicRoutes.js';
import admissionRoutes from './routes/admissionRoutes.js';
import adminRoutes from './routes/adminRoutes.js';

const app = express();

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({ origin: config.frontendOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const requestLogger: RequestHandler = (request, response, next) => {
  const startedAt = Date.now();
  response.on('finish', () => {
    console.log(`${request.method} ${request.originalUrl} ${response.statusCode} ${Date.now() - startedAt}ms`);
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

app.use('/api/v1', authRoutes);
app.use('/api/v1', academicRoutes);
app.use('/api/v1', admissionRoutes);
app.use('/api/v1', adminRoutes);
app.use('/api', authRoutes);
app.use('/api', academicRoutes);
app.use('/api', admissionRoutes);
app.use('/api', adminRoutes);

app.use((_request, response) => {
  response.status(404).json({ success: false, message: 'Route not found' });
});

const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ success: false, message: 'Internal server error' });
};

app.use(errorHandler);

export default app;
