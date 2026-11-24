import { sequelize } from './connection.js';
import { seedTemporaryCseStaffing } from '../services/hr/temporaryCseStaffingSeed.js';

async function main(): Promise<void> {
  try {
    const result = await seedTemporaryCseStaffing();
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await sequelize.close();
  }
}

void main().catch((error: unknown) => {
  console.error('Temporary CSE staffing seeding failed.', error);
  process.exitCode = 1;
});
