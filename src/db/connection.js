import { Sequelize } from 'sequelize';
import { config } from '../config/env.js';

/** The only Sequelize instance in the application. */
export const sequelize = new Sequelize(config.database.name, config.database.user, config.database.password, {
  host: config.database.host,
  port: config.database.port,
  dialect: 'mysql',
  logging: config.database.logging ? (sql) => console.log(sql) : false,
  timezone: '+00:00',
  pool: { max: config.database.poolMax, min: 0, idle: 10_000 },
  define: { underscored: true, timestamps: true },
});

let ready = false;

export async function connectDatabase() {
  await sequelize.authenticate();
  ready = true;
}

export function isDatabaseReady() {
  return ready;
}
