import { sequelize } from './connection.js';
import '../models/index.js';
import { up } from './migrations/001-phase2.js';

export async function runMigrations(): Promise<void> {
  await up(sequelize.getQueryInterface());
  await sequelize.sync();
}
