import { config } from '../src/config/env.js';
import { isLocalDevelopmentDatabase } from '../src/db/hrConnection.js';

export function isSharedLocalDevelopmentHrTestDatabase(): boolean {
  return config.nodeEnv === 'test'
    && config.databaseTesting.environment === 'development'
    && process.env.HRMS_ALLOW_SHARED_DEV_TEST_DB === 'true'
    && process.env.HRMS_DEV_DATABASE_NAME === config.database.name
    && !config.database.name.endsWith('_test')
    && isLocalDevelopmentDatabase();
}
