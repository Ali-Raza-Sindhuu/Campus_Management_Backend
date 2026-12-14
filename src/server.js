import { config } from './config/env.js';
import { connectDatabase, sequelize } from './db/connection.js';
import { logger } from './shared/lib/logger.js';
import { app } from './app.js';

try {
  await connectDatabase();
  logger.info(`Connected to database "${config.database.name}"`);
} catch (error) {
  logger.error('Database connection failed — run "npm run setup" and check DB_* settings in .env', error.message);
  process.exit(1);
}

const server = app.listen(config.port, () => logger.info(`API listening on http://localhost:${config.port}/api/v1`));

const shutdown = () => {
  server.close(async () => {
    await sequelize.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
