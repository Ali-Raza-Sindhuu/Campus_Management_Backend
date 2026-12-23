import { json, select, selectOne } from '../../shared/db/query.js';

export async function getInstitution() {
  const profile = await selectOne('SELECT * FROM institution_profile ORDER BY id LIMIT 1', {}, ['latitude', 'longitude']);
  if (!profile) return null;
  const { id, version, createdAt, updatedAt, ...rest } = profile;
  return { ...rest, socialLinks: json(profile.socialLinks, {}) };
}

/** Returns setting values keyed by setting key, for the given keys. */
export async function getSettings(keys) {
  const rows = await select('SELECT `key`, value FROM settings WHERE `key` IN (:keys)', { keys });
  return Object.fromEntries(rows.map((row) => [row.key, json(row.value)]));
}
