import type { QueryInterface } from 'sequelize';
import { DataTypes, QueryTypes } from 'sequelize';
import { addColumns, dropColumns, uint } from '../hrMigrationHelpers.js';

const TABLE = 'hr_requisition_approval_decisions';
const OLD_INDEX = 'uq_hr_req_decision_stage';
const NEW_INDEX = 'uq_hr_req_decision_cycle_stage';

export async function up(queryInterface: QueryInterface): Promise<void> {
  await addColumns(queryInterface, 'hr_requisitions', {
    approval_cycle: uint(false, 1),
    approval_chain_snapshot: { type: DataTypes.JSON, allowNull: true },
  });
  await addColumns(queryInterface, TABLE, {
    approval_cycle: uint(false, 1),
  });

  const indexes = await queryInterface.showIndex(TABLE) as Array<{ name: string }>;
  if (!indexes.some((index) => index.name === NEW_INDEX)) {
    await queryInterface.addIndex(TABLE, ['requisition_id', 'approval_cycle', 'stage_no'], {
      name: NEW_INDEX,
      unique: true,
    });
  }
  if (indexes.some((index) => index.name === OLD_INDEX)) {
    await queryInterface.removeIndex(TABLE, OLD_INDEX);
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const [duplicate] = await queryInterface.sequelize.query<{ requisition_id: number; stage_no: number }>(
    `SELECT requisition_id, stage_no
     FROM ${TABLE}
     GROUP BY requisition_id, stage_no
     HAVING COUNT(*) > 1
     LIMIT 1`,
    { type: QueryTypes.SELECT }
  );
  if (duplicate) {
    throw new Error('Cannot remove approval cycles while a requisition has decisions from multiple cycles.');
  }

  const indexes = await queryInterface.showIndex(TABLE) as Array<{ name: string }>;
  if (!indexes.some((index) => index.name === OLD_INDEX)) {
    await queryInterface.addIndex(TABLE, ['requisition_id', 'stage_no'], { name: OLD_INDEX, unique: true });
  }
  if (indexes.some((index) => index.name === NEW_INDEX)) {
    await queryInterface.removeIndex(TABLE, NEW_INDEX);
  }
  await dropColumns(queryInterface, TABLE, ['approval_cycle']);
  await dropColumns(queryInterface, 'hr_requisitions', ['approval_cycle', 'approval_chain_snapshot']);
}
