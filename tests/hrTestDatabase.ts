import { config } from '../src/config/env.js';
import { isLocalDevelopmentDatabase } from '../src/db/hrConnection.js';

export function isConfiguredDatabaseTestAllowed(): boolean {
  return process.env.CMS_ENABLE_DB_TESTS === 'true'
    && config.nodeEnv !== 'production'
    && isLocalDevelopmentDatabase();
}
