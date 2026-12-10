import dotenv from 'dotenv';
import { isValidPassword, passwordPolicyMessage } from '../lib/passwordPolicy.js';

dotenv.config();

const nodeEnv = process.env.APP_ENV ?? process.env.NODE_ENV ?? 'development';
const databaseDialect = process.env.DB_DIALECT ?? process.env.DB_DRIVER ?? 'mysql';
if (databaseDialect !== 'mysql') {
  throw new Error('DB_DIALECT must be mysql; both XAMPP and Docker use MySQL.');
}

const databasePort = Number(process.env.DB_PORT ?? 3306);
if (!Number.isInteger(databasePort) || databasePort < 1 || databasePort > 65535) {
  throw new Error('DB_PORT must be a valid TCP port.');
}
const appPort = Number(process.env.APP_PORT ?? process.env.PORT ?? 8000);
if (!Number.isInteger(appPort) || appPort < 1 || appPort > 65535) {
  throw new Error('APP_PORT must be a valid TCP port.');
}
const adminPassword = process.env.ADMIN_PASSWORD ?? '';

export const config = {
  port: appPort,
  nodeEnv,
  frontendOrigin: process.env.FRONTEND_URL ?? process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
  apiVersion: process.env.API_VERSION ?? '1.0.0',
  database: {
    dialect: 'mysql' as const,
    host: process.env.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? 3306),
    name: process.env.DB_NAME ?? 'campus_management',
    user: process.env.DB_USER ?? 'root',
    password: process.env.DB_PASSWORD ?? '',
    poolMax: Number(process.env.DB_POOL_MAX ?? 10),
    poolMin: Number(process.env.DB_POOL_MIN ?? 0),
  },
  admin: {
    name: process.env.ADMIN_NAME ?? '',
    email: process.env.ADMIN_EMAIL ?? '',
    username: process.env.ADMIN_USERNAME ?? '',
    password: adminPassword,
  },
  uploads: {
    storage: process.env.UPLOAD_STORAGE ?? 'local',
    directory: process.env.UPLOAD_DIRECTORY ?? 'storage/private/admissions',
    maxFileSize: Number(process.env.MAX_FILE_SIZE ?? 5 * 1024 * 1024),
  },
  payment: {
    provider: process.env.PAYMENT_PROVIDER ?? 'none',
    sandboxSecret: process.env.PAYMENT_SANDBOX_SECRET ?? 'dev-sandbox-secret-change-me',
  },
  email: {
    host: process.env.SMTP_HOST ?? '',
    port: Number(process.env.SMTP_PORT ?? 587),
    username: process.env.SMTP_USERNAME ?? '',
    password: process.env.SMTP_PASSWORD ?? '',
    fromEmail: process.env.SMTP_FROM_EMAIL ?? '',
    fromName: process.env.SMTP_FROM_NAME ?? 'University Admissions',
    secure: process.env.SMTP_SECURE === 'true',
  },
  studentEmailDomain: process.env.STUDENT_EMAIL_DOMAIN ?? '',
  admission: { defaultSectionCapacity: Number(process.env.DEFAULT_SECTION_CAPACITY ?? 40) },
  applicant: { otpSecret: process.env.APPLICANT_OTP_SECRET ?? '' },
  databaseTesting: {
    enabled: process.env.ENABLE_DB_TEST_CONSOLE === 'true',
  },
};

export function validateStartupConfig(): void {
  if (!config.database.host.trim() || !config.database.name.trim() || !config.database.user.trim()) {
    throw new Error('DB_HOST, DB_NAME, and DB_USER must be configured.');
  }
  if (!Number.isInteger(config.database.poolMax) || config.database.poolMax < 1
    || !Number.isInteger(config.database.poolMin) || config.database.poolMin < 0
    || config.database.poolMin > config.database.poolMax) {
    throw new Error('DB_POOL_MIN and DB_POOL_MAX must be valid, ordered non-negative integers.');
  }
  if (!Number.isInteger(config.uploads.maxFileSize) || config.uploads.maxFileSize < 1) {
    throw new Error('MAX_FILE_SIZE must be a positive integer.');
  }
  if (!config.admin.name.trim() || !config.admin.email.trim() || !config.admin.username.trim() || !isValidPassword(config.admin.password)) {
    throw new Error(`Set ADMIN_NAME, ADMIN_EMAIL, ADMIN_USERNAME, and a valid ADMIN_PASSWORD. ${passwordPolicyMessage}`);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.admin.email)) {
    throw new Error('ADMIN_EMAIL must be a valid email address.');
  }
  if (!/^[A-Za-z0-9._-]{3,64}$/.test(config.admin.username.trim())) {
    throw new Error('ADMIN_USERNAME must be 3-64 characters and contain only letters, numbers, dots, underscores, or hyphens.');
  }
  if (config.nodeEnv === 'production' && !config.database.password) {
    throw new Error('DB_PASSWORD is required in production.');
  }
  if (config.nodeEnv === 'production' && config.applicant.otpSecret.length < 32) {
    throw new Error('APPLICANT_OTP_SECRET must contain at least 32 characters in production.');
  }
  if (!Number.isInteger(config.email.port) || config.email.port < 1 || config.email.port > 65535) {
    throw new Error('SMTP_PORT must be a valid TCP port.');
  }
}
