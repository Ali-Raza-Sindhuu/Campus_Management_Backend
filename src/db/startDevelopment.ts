import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from '../config/env.js';
import { isLocalDevelopmentDatabase } from './hrConnection.js';
import { prepareDevelopmentDatabase } from './developmentDatabaseSetup.js';

const tsxCli = resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');

function startServer(): void {
  const server = spawn(process.execPath, [tsxCli, 'watch', 'src/server.ts'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });

  const forwardSignal = (signal: NodeJS.Signals) => {
    if (server.exitCode === null) server.kill(signal);
  };
  process.once('SIGINT', () => forwardSignal('SIGINT'));
  process.once('SIGTERM', () => forwardSignal('SIGTERM'));
  server.once('error', (error) => {
    console.error('Unable to start the CMS development server.', error);
    process.exitCode = 1;
  });
  server.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

if (config.nodeEnv === 'development' && isLocalDevelopmentDatabase()) {
  try {
    prepareDevelopmentDatabase();
  } catch (error) {
    console.error('Local CMS development database preparation failed; the backend was not started.', error);
    process.exitCode = 1;
  }
} else if (config.nodeEnv === 'development') {
  console.warn('Automatic HRMS migrations and demo seeding were skipped because the configured database host is not local.');
}

if (process.exitCode !== 1) startServer();
