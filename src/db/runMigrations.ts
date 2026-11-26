import { connectDatabase, disconnectDatabase } from './connection.js';
import { runMigrations } from './migrate.js';
import { logger } from '../lib/logger.js';

try {
  await connectDatabase();
  await runMigrations();
  logger.info('Database migrations completed successfully.');
} catch (error) {
  logger.error('Database migrations failed.', error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
