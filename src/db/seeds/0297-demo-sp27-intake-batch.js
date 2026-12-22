/**
 * Spring 2027 intake batch BSCS-SP27 (sections A–C) under the BSCS-2025 scheme — the batch Admissions hands new
 * students to (docs/13 §7.0 AD2/AD13). Older databases got it by hand in the Academics rehearsal; a new install
 * (Docker, docs/06) gets it here. BSAI deliberately has no SP27 batch (AD2). Skipped when it already exists.
 */
export const productionSafe = false;

export async function run(sequelize) {
  const one = async (sql, replacements) => (await sequelize.query(sql, { replacements, type: 'SELECT' }))[0];
  if (await one("SELECT id FROM batches WHERE code = 'BSCS-SP27'")) return;
  const program = await one("SELECT id FROM programs WHERE code = 'BSCS'");
  const curriculum = await one("SELECT id FROM curricula WHERE code = 'BSCS-2025'");
  const term = await one("SELECT id FROM terms WHERE code = 'SP27'");
  if (!program || !curriculum || !term) return;
  const [batchId] = await sequelize.query("INSERT INTO batches (program_id, curriculum_id, intake_term_id, code, name, status) VALUES (:programId, :curriculumId, :termId, 'BSCS-SP27', 'BSCS Spring 2027 intake', 'active')",
    { replacements: { programId: program.id, curriculumId: curriculum.id, termId: term.id }, type: 'INSERT' });
  for (const code of ['A', 'B', 'C']) {
    await sequelize.query("INSERT INTO batch_sections (batch_id, code, capacity, shift) VALUES (:batchId, :code, 40, 'morning')", { replacements: { batchId, code }, type: 'INSERT' });
  }
  console.log('  SP27 intake batch: BSCS-SP27 with sections A–C');
}
