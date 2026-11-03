import { connectDatabase, disconnectDatabase } from './connection.js';
import { runMigrations } from './migrate.js';

try {
  await connectDatabase();
  await runMigrations();
  console.log('Database migrations completed successfully.');
} catch (error) {
  console.error('Database migrations failed.', error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
