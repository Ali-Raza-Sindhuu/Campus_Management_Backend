import { plural } from '../shared/lib/plural.js';
import { readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { config } from '../config/env.js';
import { sequelize } from './connection.js';
import { bootstrapIdentity } from '../modules/identity/index.js';
import { applySiteContent } from './content/siteContent.js';
import { runSeeds } from './seedRunner.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, 'migrations');
const seedsDir = path.join(here, 'seeds');

async function createDatabase() {
  const { host, port, user, password, name } = config.database;
  const connection = await mysql.createConnection({ host, port, user, password });
  await connection.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await connection.end();
  console.log(`Database "${name}" is ready`);
}

async function ensureMigrationTable() {
  await sequelize.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(190) PRIMARY KEY,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

async function listMigrations() {
  const files = (await readdir(migrationsDir)).filter((file) => /^\d{4}-[a-z0-9-]+\.js$/.test(file)).sort();
  const numbers = files.map((file) => file.slice(0, 4));
  const duplicate = numbers.find((number, index) => numbers.indexOf(number) !== index);
  if (duplicate) throw new Error(`Duplicate migration number ${duplicate}`);
  return files;
}

async function appliedMigrations() {
  await ensureMigrationTable();
  const [rows] = await sequelize.query('SELECT name FROM schema_migrations');
  return new Set(rows.map((row) => row.name));
}

async function migrate() {
  const applied = await appliedMigrations();
  for (const file of await listMigrations()) {
    if (applied.has(file)) continue;
    const migration = await import(pathToFileURL(path.join(migrationsDir, file)).href);
    console.log(`Applying ${file}`);
    for (const statement of migration.up) await sequelize.query(statement);
    await sequelize.query('INSERT INTO schema_migrations (name) VALUES (?)', { replacements: [file] });
  }
  console.log('Migrations are up to date');
  const identity = await bootstrapIdentity();
  console.log(`Access control synced: ${identity.permissions.added} permissions added, ${identity.permissions.removed} removed, ${identity.roles} system roles`);
  if (identity.withoutScope) console.log(`${plural(identity.withoutScope, 'HOD or Dean role')} have no department or faculty and stay closed. Open Users, choose the role and set it.`);
  if (identity.admin) {
    console.log(`Super Admin created: ${identity.admin.username} <${identity.admin.email}> — sign in at /admin/login`);
    if (identity.admin.generatedPassword) console.log(`No ADMIN_PASSWORD was set; one-time password: ${identity.admin.generatedPassword} (you must change it at first sign-in)`);
  }
  const content = await applySiteContent(sequelize);
  console.log(`Website content ready: ${content.added} items added, ${content.updated} updated, ${content.files} photos copied`);
}

async function status() {
  const applied = await appliedMigrations();
  for (const file of await listMigrations()) console.log(`${applied.has(file) ? '[x]' : '[ ]'} ${file}`);
}

async function fresh() {
  if (config.isProduction) throw new Error('db:fresh is not allowed in production');
  const [tables] = await sequelize.query('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()');
  await sequelize.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const { name } of tables) await sequelize.query(`DROP TABLE IF EXISTS \`${name}\``);
  await sequelize.query('SET FOREIGN_KEY_CHECKS = 1');
  console.log(`Dropped ${tables.length} tables`);
  await migrate();
}

/** `npm run seed` — demo data is skipped in production unless `npm run seed -- --demo` (a demo server, docs/05). */
async function seed() {
  const demo = process.argv.includes('--demo');
  // Demo users share this password; without it they would get the development one, which is public in the repository.
  if (demo && config.isProduction && (config.admin.password ?? '').length < 12) throw new Error('Set ADMIN_PASSWORD (12+ characters) before loading demo data on a server: the demo users get this password');
  const { failed } = await runSeeds(sequelize, { seedsDir, demo, isProduction: config.isProduction });
  if (failed.length) process.exitCode = 1;
}

const commands = { create: createDatabase, migrate, status, fresh, seed };
const command = process.argv[2];

try {
  if (!commands[command]) throw new Error(`Unknown command "${command}". Use: ${Object.keys(commands).join(', ')}`);
  await commands[command]();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await sequelize.close().catch(() => {});
}
