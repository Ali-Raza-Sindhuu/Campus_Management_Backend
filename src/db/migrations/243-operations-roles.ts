import { QueryTypes, type QueryInterface } from 'sequelize';
export async function up(q: QueryInterface): Promise<void> {
  const sequelize = q.sequelize;
  await sequelize.query("INSERT IGNORE INTO roles (name) VALUES ('HOSTEL_WARDEN')", { type: QueryTypes.INSERT });
}
export async function down(): Promise<void> { /* Applied migrations are immutable. */ }
