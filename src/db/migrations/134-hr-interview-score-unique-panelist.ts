import type { QueryInterface } from 'sequelize';
import { QueryTypes } from 'sequelize';

const INDEX_NAME = 'uq_hr_interview_scores_panelist';

export async function up(queryInterface: QueryInterface): Promise<void> {
  const [duplicate] = await queryInterface.sequelize.query<{ round_id: number; panelist_employee_id: number }>(
    `SELECT round_id, panelist_employee_id
     FROM hr_interview_scores
     GROUP BY round_id, panelist_employee_id
     HAVING COUNT(*) > 1
     LIMIT 1`,
    { type: QueryTypes.SELECT },
  );
  if (duplicate) {
    throw new Error('Cannot enforce one interview score per panelist because duplicate scores already exist.');
  }
  const indexes = await queryInterface.showIndex('hr_interview_scores') as Array<{ name: string }>;
  if (!indexes.some((index) => index.name === INDEX_NAME)) {
    await queryInterface.addIndex('hr_interview_scores', ['round_id', 'panelist_employee_id'], {
      name: INDEX_NAME,
      unique: true,
    });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const indexes = await queryInterface.showIndex('hr_interview_scores') as Array<{ name: string }>;
  if (indexes.some((index) => index.name === INDEX_NAME)) {
    await queryInterface.removeIndex('hr_interview_scores', INDEX_NAME);
  }
}
