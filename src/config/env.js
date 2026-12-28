import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_PORT: z.coerce.number().int().positive().default(8000),
  FRONTEND_ORIGIN: z.string().default('http://localhost:5173'),
  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().positive().default(3306),
  DB_NAME: z.string().default('northbridge_cms'),
  DB_USER: z.string().default('root'),
  DB_PASSWORD: z.string().default(''),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  DB_LOGGING: z.enum(['true', 'false']).default('false'),
  STORAGE_DIR: z.string().default('storage/private'),
  MAX_FILE_SIZE: z.coerce.number().int().positive().default(5 * 1024 * 1024),
  // First Super Admin, created by `npm run migrate` when no Super Admin exists yet (docs/01 §3.3).
  ADMIN_USERNAME: z.string().trim().min(3).default('superadmin'),
  ADMIN_EMAIL: z.string().trim().pipe(z.email()).default('superadmin@northbridge.edu.pk'),
  ADMIN_NAME: z.string().trim().min(2).default('System Administrator'),
  ADMIN_PASSWORD: z.string().optional(),
  SESSION_COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  PUBLIC_STORAGE_DIR: z.string().default('storage/public'),
  // Key for personal identifiers at rest (employee CNIC, docs/13 HR2). Required in production.
  DATA_ENCRYPTION_KEY: z.string().min(32).optional(),
  // Proxy hops in front of Node (Express 'trust proxy'): 'loopback' locally; 1 behind cPanel Apache/Passenger (docs/05).
  TRUST_PROXY: z.string().default('loopback'),
  // Optional: folder holding the built frontend (dist). When set, this server also serves the React app on one domain.
  SERVE_FRONTEND_DIR: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration', parsed.error.issues);
  process.exit(1);
}

const env = parsed.data;
if (env.NODE_ENV === 'production' && !env.DATA_ENCRYPTION_KEY) {
  console.error('DATA_ENCRYPTION_KEY is required in production (at least 32 characters).');
  process.exit(1);
}

/** Browsers send an origin without a trailing slash; "https://site.pk/" copied from the address bar must still match. */
export const originList = (value) => value.split(',').map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean);

/** The only reader of process.env in the application. */
export const config = {
  nodeEnv: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  port: env.APP_PORT,
  frontendOrigins: originList(env.FRONTEND_ORIGIN),
  database: {
    host: env.DB_HOST,
    port: env.DB_PORT,
    name: env.DB_NAME,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    poolMax: env.DB_POOL_MAX,
    logging: env.DB_LOGGING === 'true',
  },
  admin: {
    username: env.ADMIN_USERNAME,
    email: env.ADMIN_EMAIL.toLowerCase(),
    fullName: env.ADMIN_NAME,
    password: env.ADMIN_PASSWORD,
  },
  session: {
    cookieName: 'cms_session',
    applicantCookieName: 'cms_applicant_session',
    secureCookie: env.SESSION_COOKIE_SECURE ? env.SESSION_COOKIE_SECURE === 'true' : env.NODE_ENV === 'production',
    idleMinutes: { admin: 30, teacher: 120, student: 120, applicant: 120 },
    absoluteHours: 8,
  },
  dataKey: env.DATA_ENCRYPTION_KEY ?? 'northbridge-development-data-key-not-for-production',
  trustProxy: /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY === 'true' ? true : env.TRUST_PROXY === 'false' ? false : env.TRUST_PROXY,
  frontendDirectory: env.SERVE_FRONTEND_DIR || null,
  storage: {
    directory: env.STORAGE_DIR,
    publicDirectory: env.PUBLIC_STORAGE_DIR,
    maxFileSize: env.MAX_FILE_SIZE,
  },
};
