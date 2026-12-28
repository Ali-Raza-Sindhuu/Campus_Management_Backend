import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Seeds up to this file existed before `schema_seeds`; a database that already has their data gets them marked as applied. */
const LAST_UNTRACKED = '0310';

async function ensureSeedTable(sequelize) {
  const [found] = await sequelize.query("SHOW TABLES LIKE 'schema_seeds'");
  if (found.length) return;
  await sequelize.query(`CREATE TABLE IF NOT EXISTS schema_seeds (
    name VARCHAR(190) PRIMARY KEY,
    applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

/** The seed files to run now: not applied yet, and allowed in this environment. */
export function pendingSeeds(files, applied, { seededBefore = false } = {}) {
  const old = seededBefore && !applied.size ? files.filter((file) => file.slice(0, 4) <= LAST_UNTRACKED) : [];
  return { baseline: old, pending: files.filter((file) => !applied.has(file) && !old.includes(file)) };
}

/**
 * Runs every seed file that this database does not have yet (docs/04 rule 9, docs/06 §5). A failed demo seed is reported
 * and tried again next time; a failed production seed stops the run.
 */
export async function runSeeds(sequelize, { seedsDir, demo, isProduction, log = console.log }) {
  await ensureSeedTable(sequelize);
  const files = (await readdir(seedsDir)).filter((file) => /^\d{4}-.*\.js$/.test(file)).sort();
  const [rows] = await sequelize.query('SELECT name FROM schema_seeds');
  const applied = new Set(rows.map((row) => row.name));
  const [[{ people }]] = await sequelize.query("SELECT COUNT(*) AS people FROM employees WHERE employee_no LIKE 'EMP-%'");
  const { baseline, pending } = pendingSeeds(files, applied, { seededBefore: Number(people) > 0 });
  const record = (file) => sequelize.query('INSERT IGNORE INTO schema_seeds (name) VALUES (?)', { replacements: [file] });
  for (const file of baseline) await record(file);
  const failed = [];
  for (const file of pending) {
    const module = await import(pathToFileURL(path.join(seedsDir, file)).href);
    if (module.productionSafe !== true && isProduction && !demo) { log(`Skipping ${file} (development data)`); continue; }
    log(`Seeding ${file}`);
    try {
      await module.run(sequelize);
      await record(file);
    } catch (error) {
      if (module.productionSafe === true) throw error;
      failed.push(file); log(`  ${file} did not finish: ${error.message}`);
    }
  }
  log(failed.length ? `Seeding finished; ${failed.length} demo file(s) will be tried again next time` : 'Seeding complete');
  return { ran: pending.length - failed.length, failed };
}
