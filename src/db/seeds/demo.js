import { QueryTypes } from 'sequelize';
import { config } from '../../config/env.js';
import { hashPassword, publicId } from '../../modules/identity/crypto.js';

/**
 * Helpers of the demo seeds 0400 and later (docs/04 rule 9). Records are made through the module services, by the
 * demo user whose job it is, so the demo follows the same rules as real work.
 */
const DAY = 86_400_000;
/** The day in Pakistan, `days` from today (YYYY-MM-DD). */
export const day = (days = 0) => new Date(Date.now() + 5 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
/** The next day from `days` on that is not a Sunday. */
export const workday = (days = 1) => { let at = days; while (new Date(`${day(at)}T00:00:00Z`).getUTCDay() === 0) at += 1; return day(at); };
/** A clock time in Pakistan as an ISO moment. */
export const at = (date, time) => new Date(`${date}T${time}:00+05:00`).toISOString();

export function demoTools(sequelize, title) {
  const bind = (transaction) => {
    const rows = (sql, replacements = {}) => sequelize.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
    return {
      transaction, rows, one: async (sql, replacements) => (await rows(sql, replacements))[0],
      exec: (sql, replacements = {}) => sequelize.query(sql, { replacements, transaction }),
      add: async (sql, replacements = {}) => (await sequelize.query(sql, { replacements, transaction, type: QueryTypes.INSERT }))[0],
    };
  };
  const { rows, one, exec, add } = bind();
  /** All or nothing: `work` gets the same helpers inside one transaction. */
  const together = (work) => sequelize.transaction((transaction) => work(bind(transaction)));
  const failures = [];

  /** The demo user as the actor of a service; falls back to the first administrator. */
  async function actor(username) {
    const user = await one("SELECT id FROM users WHERE username = :username AND status = 'active'", { username }) ?? await one('SELECT id FROM users ORDER BY id LIMIT 1');
    return { userId: Number(user.id), context: {} };
  }

  /** Runs one part while its table is empty. A part that cannot run says why; the other parts still run. */
  async function part(name, table, work, where = '1 = 1') {
    if (await one(`SELECT 1 AS found FROM ${table} WHERE ${where} LIMIT 1`)) return;
    try {
      const count = await work();
      console.log(`  ${title}: ${name}${count === undefined ? '' : ` (${count})`}`);
    } catch (error) {
      const fields = (error.errors ?? []).map((item) => `${item.path}: ${item.message}`).join('; ');
      failures.push(`${name}: ${error.message}${fields ? ` [${fields}]` : ''}`);
      console.log(`  ${title}: ${failures.at(-1)}`);
    }
  }
  return { rows, one, exec, add, together, actor, part, failures };
}

let sharedHash;
/** All demo users share the administrator's first password (docs/06 §4). */
export const demoPasswordHash = async () => { sharedHash ??= await hashPassword(config.admin.password ?? 'ChangeMe-Dev-2026'); return sharedHash; };

/** A demo staff user with one role. */
export async function staffUser(tools, { username, fullName, role }) {
  const existing = await tools.one('SELECT id FROM users WHERE username = :username', { username });
  if (existing) return Number(existing.id);
  const id = await tools.add(`INSERT INTO users (public_id, username, email, password_hash, full_name, status, must_change_password)
    VALUES (:publicId, :username, :email, :hash, :fullName, 'active', 0)`, { publicId: publicId(), username, email: `${username}@northbridge.edu.pk`, hash: await demoPasswordHash(), fullName });
  await tools.exec("INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, scope_id) SELECT :id, id, 'global', 0 FROM roles WHERE code = :role", { id, role });
  return Number(id);
}
