import { Sequelize } from 'sequelize';
import { config } from '../config/env.js';

export const sequelize = new Sequelize(config.database.name, config.database.user, config.database.password, {
  host: config.database.host,
  port: config.database.port,
  dialect: config.database.dialect,
  logging: false,
  define: { underscored: true, timestamps: true },
  pool: { max: config.database.poolMax, min: config.database.poolMin, acquire: 30_000, idle: 10_000, evict: 1_000 },
  dialectOptions: { connectTimeout: 10_000, enableKeepAlive: true, keepAliveInitialDelay: 0 },
  hooks: {
    afterConnect: async (connection) => {
      // Keep draft JSON and admission metadata below a predictable session
      // limit. If the DB user cannot change this variable, the server-level
      // setting remains authoritative and the connection still works.
      try {
        const mysqlConnection = connection as { promise: () => { query: (sql: string) => Promise<unknown> } };
        await mysqlConnection.promise().query('SET SESSION max_allowed_packet = 16777216');
      } catch {
        // Some managed MySQL users cannot set session packet limits.
      }
    },
  },
  retry: {
    max: 2,
    match: [/ECONNRESET/i, /PROTOCOL_CONNECTION_LOST/i, /connection is closed/i, /server has gone away/i],
  },
});

let databaseReady = false;
let recoveryInFlight: Promise<void> | null = null;

export async function connectDatabase(): Promise<void> {
  await sequelize.authenticate();
}

/** Validate the pool before starting a state-changing transaction. MySQL can
 * close an idle socket outside the application's control; Sequelize otherwise
 * may hand that socket to the next transaction. */
export async function ensureDatabaseConnection(): Promise<void> {
  if (recoveryInFlight) {
    await recoveryInFlight;
    return;
  }
  recoveryInFlight = (async () => {
    try {
      await sequelize.authenticate();
    } catch (error) {
      console.warn('Database connection was unavailable; reopening the Sequelize pool.', {
        message: error instanceof Error ? error.message : String(error),
      });
      await sequelize.authenticate();
    }
  })();
  try {
    await recoveryInFlight;
  } finally {
    recoveryInFlight = null;
  }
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
