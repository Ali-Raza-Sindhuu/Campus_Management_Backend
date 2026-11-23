import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from '../config/env.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';

export function prepareDevelopmentDatabase(): void {
  if (config.nodeEnv !== 'development' || !isLocalDevelopmentDatabase()) {
    throw new Error('Automatic HRMS demo setup is permitted only on a local development database.');
  }

  const tsxCli = resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  for (const [scriptPath, seed] of [
    ['src/db/runMigrations.ts', false],
    ['src/db/seedHrQa.ts', true],
  ] as const) {
    const env = { ...process.env };
    if (seed) env.ALLOW_DEMO_SEED = 'true';
    const result = spawnSync(process.execPath, [tsxCli, scriptPath], {
      cwd: process.cwd(),
      env,
      stdio: 'inherit',
    });
    if (result.error) {
      throw new Error(`Local development database setup failed while running ${scriptPath}: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(`Local development database setup failed while running ${scriptPath} (exit code ${result.status ?? 'unknown'}).`);
    }
  }
}
