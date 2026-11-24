import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from '../config/env.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';

export function prepareDevelopmentDatabase(): void {
  if (config.nodeEnv !== 'development' || !isLocalDevelopmentDatabase()) {
    throw new Error('Automatic schema migrations are permitted only on the configured local development database.');
  }

  const tsxCli = resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const scriptPath = 'src/db/runMigrations.ts';
  const result = spawnSync(process.execPath, [tsxCli, scriptPath], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw new Error(`Local development schema migration failed while running ${scriptPath}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Local development schema migration failed while running ${scriptPath} (exit code ${result.status ?? 'unknown'}).`);
  }
}
