import { Sequelize } from 'sequelize';
import { config } from '../config/env.js';

export const sequelize = new Sequelize(config.database.name, config.database.user, config.database.password, {
  host: config.database.host,
  port: config.database.port,
  dialect: config.database.dialect,
  logging: false,
  define: { underscored: true, timestamps: true },
  pool: { max: config.database.poolMax, min: config.database.poolMin, acquire: 30_000, idle: 10_000 },
});

let databaseReady = false;

export async function connectDatabase(): Promise<void> {
  await sequelize.authenticate();
}

export function markDatabaseReady(): void {
  databaseReady = true;
}

export function isDatabaseReady(): boolean {
  return databaseReady;
}

export async function disconnectDatabase(): Promise<void> {
  databaseReady = false;
  await sequelize.close();
}
