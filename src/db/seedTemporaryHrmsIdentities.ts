import { sequelize } from './connection.js';
import { resetAccountPassword } from '../services/hr/accountService.js';
import { seedTemporaryHrmsIdentities } from '../services/hr/temporaryIdentitySeed.js';

async function main(): Promise<void> {
  try {
    const identities = await seedTemporaryHrmsIdentities();
    const resetCredentials = process.argv.includes('--reset-credentials');
    const output = resetCredentials
      ? await Promise.all(identities.map(async (identity) => ({
        ...identity,
        temporaryPassword: (await resetAccountPassword(identity.employeeId, null)).temporaryPassword,
      })))
      : identities.map(({ temporaryPassword: _password, ...identity }) => identity);
    console.log(JSON.stringify(output, null, 2));
  } finally {
    await sequelize.close();
  }
}

void main().catch((error: unknown) => {
  console.error('Temporary HRMS identity seeding failed.', error);
  process.exitCode = 1;
});
