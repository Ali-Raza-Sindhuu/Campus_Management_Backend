import { hash } from 'bcryptjs';
import { config } from '../config/env.js';
import { AdministrationUser, Role, User } from '../models/index.js';
import { connectDatabase, disconnectDatabase } from './connection.js';
import { isValidPassword, passwordPolicyMessage } from '../lib/passwordPolicy.js';

const existingEmail = (process.env.ADMIN_OLD_EMAIL ?? config.admin.email).trim().toLowerCase();
const nextEmail = config.admin.email.trim().toLowerCase();
const nextUsername = config.admin.username.trim();

try {
  if (!existingEmail || !nextEmail || !config.admin.name.trim() || !/^[a-z0-9._-]{3,64}$/.test(nextUsername) || !isValidPassword(config.admin.password)) {
    throw new Error(`ADMIN_OLD_EMAIL/ADMIN_EMAIL, ADMIN_NAME, ADMIN_USERNAME, and a valid ADMIN_PASSWORD are required. ${passwordPolicyMessage}`);
  }

  await connectDatabase();
  const [role] = await Role.findOrCreate({ where: { name: 'SUPER_ADMIN' } });
  const user = await User.findOne({ where: { email: existingEmail } });
  if (!user) throw new Error(`No administrator account exists for ${existingEmail}. Run npm.cmd run seed:admin first.`);
  const usernameOwner = await AdministrationUser.findOne({ where: { username: nextUsername } });
  if (usernameOwner && usernameOwner.userId !== user.id) throw new Error('ADMIN_USERNAME is already assigned to another administrator.');

  await user.update({
    name: config.admin.name.trim(),
    email: nextEmail,
    passwordHash: await hash(config.admin.password, 12),
    roleId: role.id,
    isActive: true,
  });
  const [administrationAccount] = await AdministrationUser.findOrCreate({
    where: { userId: user.id },
    defaults: { userId: user.id, username: nextUsername, accountStatus: 'ACTIVE' },
  });
  await administrationAccount.update({ username: nextUsername });
  console.log('Administrator credentials updated successfully.');
} catch (error) {
  console.error('Administrator credential update failed.', error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
