import { QueryTypes } from 'sequelize';
import { sequelize } from '../../src/db/connection.js';

/**
 * Round trip for HR migrations: up, verify tables exist, down in reverse, verify tables are gone, up again.
 * Usage: npx tsx tests/hr/migrate-roundtrip.ts 100-hr-foundation 101-hr-permissions-roles
 * The base migrations (core, academic, admission) must already be applied.
 */
const names = process.argv.slice(2);
if (!names.length) { console.error('Pass migration file names (without .ts)'); process.exit(2); }
const qi = sequelize.getQueryInterface();
const modules = await Promise.all(names.map((name) => import(`../../src/db/migrations/${name}.js`) as Promise<{ up: (q: typeof qi) => Promise<void>; down: (q: typeof qi) => Promise<void> }>));
const hrTables = async (): Promise<string[]> => (await sequelize.query<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND (table_name LIKE 'hr\\_%' OR table_name LIKE 'org\\_%' OR table_name = 'section_instructors' OR table_name = 'thesis_supervisions' OR table_name = 'cohort_advisors')", { type: QueryTypes.SELECT })).map((row) => row.t).sort();
for (const m of modules) await m.up(qi);
const afterUp = await hrTables(); console.log(`after up: ${afterUp.length} HR tables`);
for (const m of [...modules].reverse()) await m.down(qi);
const afterDown = await hrTables(); console.log(`after down: ${afterDown.length} HR tables`);
for (const m of modules) await m.up(qi);
const again = await hrTables(); console.log(`after second up: ${again.length} HR tables`);
const ok = afterUp.length > 0 && afterDown.length === 0 && again.length === afterUp.length;
console.log(ok ? 'ROUND TRIP OK' : 'ROUND TRIP FAILED'); await sequelize.close(); process.exit(ok ? 0 : 1);
