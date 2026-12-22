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
  // Same SQL mode on every server (XAMPP, cPanel MySQL, Docker MariaDB): the one the system is built and tested with.
  // Strict servers otherwise refuse ISO date strings such as 2026-12-21T10:39:27Z (docs/04, docs/06).
  hooks: {
    afterConnect: async (connection) => {
      await connection.promise().query("SET SESSION sql_mode = 'NO_ZERO_IN_DATE,NO_ZERO_DATE,NO_ENGINE_SUBSTITUTION'");
    },
  },
});

let ready = false;

export async function connectDatabase() {
  await sequelize.authenticate();
  ready = true;
}

export function isDatabaseReady() {
  return ready;
}
