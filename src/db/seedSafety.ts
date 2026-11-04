import { sequelize } from './connection.js';
import { config } from '../config/env.js';

export async function prepareDemoSeed(): Promise<void> {
  if (config.nodeEnv === 'production') throw new Error('Demo seeding is refused in production.');
  if (process.env.ALLOW_DEMO_SEED !== 'true') throw new Error('Set ALLOW_DEMO_SEED=true explicitly before running a demo seed command.');
  await sequelize.authenticate();
}

export async function finishDemoSeed(): Promise<void> {
  await sequelize.close();
}
