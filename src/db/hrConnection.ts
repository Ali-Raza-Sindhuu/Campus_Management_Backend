import { config } from '../config/env.js';
import { sequelize } from './connection.js';

export function isLocalDevelopmentDatabase(host = config.database.host): boolean {
  return ['localhost', '127.0.0.1', '::1'].includes(host.toLowerCase());
}

export const isHrmsDevelopmentDatabase = config.nodeEnv === 'development'
  && isLocalDevelopmentDatabase();

export const hrSequelize = sequelize;

let ready = false;

export function isHrDatabaseReady(): boolean {
  return ready;
}

export async function connectHrDatabase(): Promise<void> {
  await sequelize.authenticate();
  ready = true;
}

export async function disconnectHrDatabase(): Promise<void> {
  ready = false;
}

export function getHrDatabaseName(): string {
  return config.database.name;
}
