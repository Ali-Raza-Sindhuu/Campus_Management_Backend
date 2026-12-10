import assert from 'node:assert/strict';
import test from 'node:test';
import { hash } from 'bcryptjs';
import { Op } from 'sequelize';
import { AdministrationUser, Role, User } from '../src/models/index.js';
import { authenticateAdmin, seedSuperAdmin } from '../src/modules/auth/accounts/services/authService.js';

function fakeUser(passwordHash: string): User {
  return {
    isActive: true,
    passwordHash,
    update: async () => undefined,
  } as unknown as User;
}

test('admin username authentication looks up staff numbers and email-derived usernames', async (context) => {
  const expectedUser = fakeUser(await hash('Valid-password!', 4));
  const lookup = context.mock.method(User, 'findAll', async () => [expectedUser]);

  const result = await authenticateAdmin('  CAMPUS.ADMIN ', 'Valid-password!', ['SUPER_ADMIN']);

  assert.equal(result, expectedUser);
  const options = lookup.mock.calls[0]?.arguments[0];
  assert.ok(options);
  const whereOptions = options.where as Record<PropertyKey, unknown>;
  assert.equal(whereOptions.isActive, true);
  assert.equal((whereOptions[Op.and] as unknown[]).length, 1);
  assert.equal((options.include as Array<{ as: string; required: boolean }>).find((item) => item.as === 'administrationAccount')?.required, true);
});

test('admin username authentication rejects ambiguous usernames', async (context) => {
  context.mock.method(User, 'findAll', async () => [fakeUser('hash-one'), fakeUser('hash-two')]);

  const result = await authenticateAdmin('shared-name', 'Valid-password!', ['SUPER_ADMIN']);

  assert.equal(result, null);
});

test('admin seeding applies the configured username to a legacy account once', async (context) => {
  let updatedUsername: string | undefined;
  const administrationAccount = {
    userId: 7,
    username: 'admin',
    staffNumber: null,
    update: async (values: { username: string }) => { updatedUsername = values.username; },
  } as unknown as AdministrationUser;
  context.mock.method(Role, 'findOrCreate', async () => [{ id: 1 } as Role, false]);
  context.mock.method(User, 'findOrCreate', async () => [{ id: 7, email: 'admin@example.test' } as User, false]);
  let accountLookup = 0;
  context.mock.method(AdministrationUser, 'findOne', async () => {
    accountLookup += 1;
    return accountLookup === 1 ? administrationAccount : null;
  });

  await seedSuperAdmin('Admin User', 'admin@example.test', 'Valid-password!', 'Campus.Admin');

  assert.equal(updatedUsername, 'Campus.Admin');
});

test('admin seeding preserves a username already changed in the profile', async (context) => {
  let updated = false;
  const administrationAccount = {
    userId: 7,
    username: 'profile-choice',
    staffNumber: null,
    update: async () => { updated = true; },
  } as unknown as AdministrationUser;
  context.mock.method(Role, 'findOrCreate', async () => [{ id: 1 } as Role, false]);
  context.mock.method(User, 'findOrCreate', async () => [{ id: 7, email: 'admin@example.test' } as User, false]);
  context.mock.method(AdministrationUser, 'findOne', async () => administrationAccount);

  await seedSuperAdmin('Admin User', 'admin@example.test', 'Valid-password!', 'campus.admin');

  assert.equal(updated, false);
});
