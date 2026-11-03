import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: Number(process.env.APP_PORT ?? process.env.PORT ?? 4000),
  nodeEnv: process.env.APP_ENV ?? process.env.NODE_ENV ?? 'development',
  frontendOrigin: process.env.FRONTEND_URL ?? process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
  apiVersion: process.env.API_VERSION ?? '1.0.0',
  database: {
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
    password: process.env.ADMIN_PASSWORD ?? '',
  },
  uploads: {
    storage: process.env.UPLOAD_STORAGE ?? 'local',
    directory: process.env.UPLOAD_DIRECTORY ?? 'storage/private/admissions',
    maxFileSize: Number(process.env.MAX_FILE_SIZE ?? 5 * 1024 * 1024),
  },
  payment: { provider: process.env.PAYMENT_PROVIDER ?? 'none' },
};
