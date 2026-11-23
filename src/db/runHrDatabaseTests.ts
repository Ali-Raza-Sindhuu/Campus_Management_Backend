import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from '../config/env.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';
import { prepareDevelopmentDatabase } from './developmentDatabaseSetup.js';

const testFiles = process.argv.slice(2);

try {
  if (config.nodeEnv !== 'development' || !isLocalDevelopmentDatabase()) {
    throw new Error('HR database tests are permitted only against the local CMS development database.');
  }
  if (testFiles.length === 0 || testFiles.some((file) => !file.startsWith('tests/hr-') || !file.endsWith('.test.ts'))) {
    throw new Error('Pass one or more HR database test files from the tests directory.');
  }

  prepareDevelopmentDatabase();
  const vitestCli = resolve(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitestCli, 'run', '--maxWorkers=1', ...testFiles], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      APP_ENV: 'test',
      NODE_ENV: 'test',
      DB_TEST_ENV: 'development',
      HRMS_ALLOW_SHARED_DEV_TEST_DB: 'true',
      HRMS_DEV_DATABASE_NAME: config.database.name,
    },
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error('HR database test setup failed.', error);
  process.exitCode = 1;
}
