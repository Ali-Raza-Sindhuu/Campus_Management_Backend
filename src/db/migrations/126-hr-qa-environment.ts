import type { QueryInterface } from 'sequelize';
import { DataTypes } from 'sequelize';
import { actor, createTable, dateTime, dropTables, enumOf, idColumn, json, str, text, timestamps } from '../hrMigrationHelpers.js';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await createTable(queryInterface, 'hr_qa_requirements', {
    id: idColumn,
    module_code: str(60, false),
    requirement_key: str(100, false),
    title: str(200, false),
    requirement_text: text(false),
    verification_status: enumOf(['PENDING', 'PARTIAL', 'VERIFIED', 'BLOCKED'], false, 'PENDING'),
    test_file: str(255, true),
    test_name: str(255, true),
    evidence: json(true),
    ...timestamps,
  }, [
    { fields: ['module_code', 'requirement_key'], name: 'uq_hr_qa_requirement', unique: true },
    { fields: ['verification_status'], name: 'idx_hr_qa_status' },
  ]);

  await createTable(queryInterface, 'hr_qa_runs', {
    id: idColumn,
    module_code: str(60, false),
    run_label: str(150, false),
    environment: str(30, false),
    status: enumOf(['RUNNING', 'PASSED', 'FAILED', 'BLOCKED'], false, 'RUNNING'),
    initiated_by: actor(),
    mock_adapters: json(true),
    summary: json(true),
    started_at: dateTime(false),
    completed_at: dateTime(true),
  });

  await createTable(queryInterface, 'hr_qa_results', {
    id: idColumn,
    run_id: { type: DataTypes.INTEGER.UNSIGNED, allowNull: false, references: { model: 'hr_qa_runs', key: 'id' }, onDelete: 'CASCADE', onUpdate: 'CASCADE' },
    requirement_key: str(100, false),
    test_file: str(255, true),
    test_name: str(255, true),
    status: enumOf(['PASSED', 'FAILED', 'SKIPPED', 'BLOCKED'], false),
    evidence: json(true),
    duration_ms: { type: DataTypes.INTEGER.UNSIGNED, allowNull: true },
    ...timestamps,
  }, [
    { fields: ['run_id', 'requirement_key'], name: 'uq_hr_qa_run_requirement', unique: true },
  ]);
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  await dropTables(queryInterface, ['hr_qa_results', 'hr_qa_runs', 'hr_qa_requirements']);
}
