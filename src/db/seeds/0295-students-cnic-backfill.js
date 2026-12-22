import { QueryTypes } from 'sequelize';
import { encryptField, hashField, maskCnic } from '../../shared/lib/secureField.js';

/**
 * Students v3.2 (docs/13 ST3): students enrolled through Admissions before migration 0045 have no encrypted CNIC.
 * Copy it from the enrolment handoff snapshot. Skips a CNIC already held by another student. Safe to re-run; production-safe.
 */
export const productionSafe = true;

export async function run(sequelize) {
  const rows = await sequelize.query(`SELECT s.id, JSON_UNQUOTE(JSON_EXTRACT(h.personal_snapshot, '$.cnic')) AS cnic FROM students s
    JOIN admission_enrollment_handoffs h ON h.application_id = s.application_id WHERE s.cnic_hash IS NULL`, { type: QueryTypes.SELECT });
  let filled = 0;
  for (const row of rows) {
    if (!/^\d{5}-\d{7}-\d$/.test(row.cnic ?? '')) continue;
    const hash = hashField(row.cnic);
    const [clash] = await sequelize.query('SELECT id FROM students WHERE cnic_hash = ?', { replacements: [hash], type: QueryTypes.SELECT });
    if (clash) continue;
    await sequelize.query('UPDATE students SET cnic_ciphertext = ?, cnic_hash = ?, cnic_masked = ? WHERE id = ?', { replacements: [encryptField(row.cnic), hash, maskCnic(row.cnic), row.id] });
    filled += 1;
  }
  console.log(`  student CNICs: ${filled} filled from enrolment records`);
}
