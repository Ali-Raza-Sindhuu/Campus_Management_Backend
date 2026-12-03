import { Op } from 'sequelize';
import { sequelize } from './connection.js';
import { HrCandidate } from '../modules/hr/recruitment/models/recruitment.js';
import { HrEligibilityRule } from '../modules/hr/people/models/qualifications.js';
import { todayIso } from '../modules/hr/people/services/dates.js';

async function main(): Promise<void> {
  try {
    const candidate = await HrCandidate.findByPk(17);
    const today = todayIso();
    const rule = await HrEligibilityRule.findOne({
      where: {
        academicRank: 'ASSISTANT_PROFESSOR',
        disciplineGroup: 'GENERAL',
        status: 'PUBLISHED',
        effectiveFrom: { [Op.lte]: today },
        [Op.or]: [{ effectiveUntil: null }, { effectiveUntil: { [Op.gte]: today } }],
      },
      order: [['effectiveFrom', 'DESC']],
    });
    console.log(JSON.stringify({ candidate: candidate?.toJSON() ?? null, rule: rule?.toJSON() ?? null }, null, 2));
  } finally {
    await sequelize.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
