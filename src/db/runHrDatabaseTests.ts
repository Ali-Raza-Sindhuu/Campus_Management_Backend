import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from '../config/env.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';

const testFiles = process.argv.slice(2);

try {
  if (process.env.CMS_ENABLE_DB_TESTS !== 'true') {
    throw new Error('Set CMS_ENABLE_DB_TESTS=true to run database-backed tests against the configured CMS database.');
  }
  if (config.nodeEnv === 'production' || !isLocalDevelopmentDatabase()) {
    throw new Error('Database-backed tests are permitted only against the configured local non-production CMS database.');
  }
  if (testFiles.length === 0 || testFiles.some((file) => !file.startsWith('tests/hr-') || !file.endsWith('.test.ts'))) {
    throw new Error('Pass one or more HR database test files from the tests directory.');
  }

  console.log(`Running database-backed tests against configured database ${config.database.name} at ${config.database.host}:${config.database.port}.`);
  const vitestCli = resolve(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs');
  const result = spawnSync(process.execPath, [vitestCli, 'run', '--maxWorkers=1', ...testFiles], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch (error) {
  console.error('HR database test setup failed.', error);
  process.exitCode = 1;
}
