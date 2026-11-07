import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

export async function up(query: QueryInterface): Promise<void> {
  const legacyTables = [
    ['admission_seat_allocations', 'legacy_admission_seat_allocations'],
    ['admission_merit_lists', 'legacy_admission_merit_lists'],
    ['admission_merit_score_history', 'legacy_admission_merit_score_history'],
    ['admission_test_candidates', 'legacy_admission_test_candidates'],
    ['admission_tests', 'legacy_admission_tests'],
  ] as const;
  for (const [table, archived] of legacyTables) {
    if (await query.tableExists(table) && !(await query.tableExists(archived))) await query.renameTable(table, archived);
  }
  if (await query.tableExists('program_admission_sessions')) {
    const columns = await query.describeTable('program_admission_sessions');
    if (columns.admission_mode) {
      await query.sequelize.query("UPDATE program_admission_sessions SET admission_mode = 'DIRECT_ADMISSION' WHERE admission_mode <> 'DIRECT_ADMISSION'", { type: QueryTypes.BULKUPDATE });
      await query.changeColumn('program_admission_sessions', 'admission_mode', { type: DataTypes.ENUM('DIRECT_ADMISSION'), allowNull: false, defaultValue: 'DIRECT_ADMISSION' });
    }
  }
  if (await query.tableExists('admission_offers')) {
    const columns = await query.describeTable('admission_offers');
    if (columns.decision_source) await query.changeColumn('admission_offers', 'decision_source', { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'DIRECT_DECISION' });
  }
}

export async function down(query: QueryInterface): Promise<void> {
  const legacyTables = [
    ['legacy_admission_tests', 'admission_tests'],
    ['legacy_admission_test_candidates', 'admission_test_candidates'],
    ['legacy_admission_merit_score_history', 'admission_merit_score_history'],
    ['legacy_admission_merit_lists', 'admission_merit_lists'],
    ['legacy_admission_seat_allocations', 'admission_seat_allocations'],
  ] as const;
  for (const [archived, table] of legacyTables) {
    if (await query.tableExists(archived) && !(await query.tableExists(table))) await query.renameTable(archived, table);
  }
  if (await query.tableExists('program_admission_sessions')) {
    const columns = await query.describeTable('program_admission_sessions');
    if (columns.admission_mode) await query.changeColumn('program_admission_sessions', 'admission_mode', { type: DataTypes.ENUM('TEST_BASED', 'DIRECT_ADMISSION'), allowNull: false, defaultValue: 'DIRECT_ADMISSION' });
  }
  if (await query.tableExists('admission_offers')) {
    const columns = await query.describeTable('admission_offers');
    if (columns.decision_source) await query.changeColumn('admission_offers', 'decision_source', { type: DataTypes.ENUM('TEST_ALLOCATION', 'DIRECT_DECISION'), allowNull: false, defaultValue: 'DIRECT_DECISION' });
  }
}
