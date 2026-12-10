import http from 'node:http';
import app from './app.js';
import { config, validateStartupConfig } from './config/env.js';
import { connectDatabase, disconnectDatabase, markDatabaseReady } from './db/connection.js';
import { connectHrDatabase, disconnectHrDatabase } from './db/hrConnection.js';
import { runMigrations } from './db/migrate.js';
import { initializeAdmin } from './modules/auth/index.js';
import { deliverPendingAdmissionEmails, processAdmissionCommunicationQueue } from './modules/admissions/index.js';

const server = http.createServer(app);

try {
  validateStartupConfig();
} catch (error) {
  console.error('Backend configuration is invalid.', error);
  process.exitCode = 1;
  throw error;
}

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${config.port} is already in use. Stop the existing process or set a different APP_PORT.`);
  } else {
    console.error('Backend server failed to start.', error);
  }
  process.exitCode = 1;
});

server.listen(config.port, () => {
  console.log(`University CMS API listening on http://localhost:${config.port}`);
  void connectDatabase().then(() => {
    if (process.env.RUN_MIGRATIONS_ON_STARTUP === 'true') {
      console.warn('RUN_MIGRATIONS_ON_STARTUP is enabled; applying migrations during startup.');
      return runMigrations();
    }
    return undefined;
  }).then(() => initializeAdmin(config.admin.name, config.admin.email, config.admin.password, config.admin.username)).then(async () => {
    try {
      await connectHrDatabase();
      console.log('HRMS database initialized and ready.');
    } catch (error) {
      console.error('HRMS database is unavailable; non-HR CMS modules will remain available.', error);
    }
    markDatabaseReady();
    console.log('Database initialized and ready.');
    setInterval(() => {
      void processAdmissionCommunicationQueue().catch((error: unknown) => console.error('Admission communication queue processing failed:', error instanceof Error ? error.message : String(error)));
      void deliverPendingAdmissionEmails().catch((error: unknown) => console.error('Admission email delivery configuration/error:', error instanceof Error ? error.message : String(error)));
    }, 30000);
  }).catch((error: unknown) => console.error('Database initialization failed. Readiness will remain unavailable.', error));
});

const shutdown = (signal: string) => {
  console.log(`${signal} received. Shutting down gracefully.`);
  server.close((error) => {
    if (error) {
      console.error(error);
      process.exitCode = 1;
    }
    void Promise.allSettled([disconnectDatabase(), disconnectHrDatabase()]).finally(() => process.exit());
  });
};

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
