import { DataTypes, QueryTypes, type QueryInterface } from 'sequelize';

interface AdminUsernameRow {
  user_id: number;
  username: string | null;
  staff_number: string | null;
  email: string | null;
}

const usernameIndex = 'administration_user_username_unique';

function hasUsernameIndex(indexes: object): boolean {
  return Array.isArray(indexes) && indexes.some((index: unknown) =>
    typeof index === 'object' && index !== null && 'name' in index && index.name === usernameIndex,
  );
}

function normalizeUsername(value: string | null, userId: number): string {
  const cleaned = (value ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64);
  const fallback = cleaned.length >= 3 ? cleaned : `admin-${userId}`;
  return fallback.slice(0, 64);
}

export async function up(queryInterface: QueryInterface): Promise<void> {
  let columns = await queryInterface.describeTable('administration_user');
  if (!columns.username) {
    await queryInterface.addColumn('administration_user', 'username', { type: DataTypes.STRING(64), allowNull: true });
  }

  const rows = await queryInterface.sequelize.query<AdminUsernameRow>(`
    SELECT administration_user.user_id, administration_user.username,
      administration_user.staff_number, users.email
    FROM administration_user
    LEFT JOIN users ON users.id = administration_user.user_id
    ORDER BY administration_user.user_id
  `, { type: QueryTypes.SELECT });
  const usedUsernames = new Set<string>();

  for (const row of rows) {
    const emailUsername = row.email?.split('@')[0] ?? null;
    const base = normalizeUsername(row.username || row.staff_number || emailUsername, row.user_id);
    let username = base;
    let suffix = 0;
    while (usedUsernames.has(username.toLowerCase())) {
      suffix += 1;
      const marker = `-${row.user_id}${suffix > 1 ? `-${suffix}` : ''}`;
      username = `${base.slice(0, 64 - marker.length)}${marker}`;
    }
    usedUsernames.add(username.toLowerCase());
    await queryInterface.bulkUpdate('administration_user', { username }, { user_id: row.user_id });
  }

  await queryInterface.changeColumn('administration_user', 'username', { type: DataTypes.STRING(64), allowNull: false });
  const indexes = await queryInterface.showIndex('administration_user');
  if (!hasUsernameIndex(indexes)) {
    await queryInterface.addIndex('administration_user', ['username'], { unique: true, name: usernameIndex });
  }
}

export async function down(queryInterface: QueryInterface): Promise<void> {
  const columns = await queryInterface.describeTable('administration_user');
  if (!columns.username) return;
  const indexes = await queryInterface.showIndex('administration_user');
  if (hasUsernameIndex(indexes)) {
    await queryInterface.removeIndex('administration_user', usernameIndex);
  }
  await queryInterface.removeColumn('administration_user', 'username');
}
