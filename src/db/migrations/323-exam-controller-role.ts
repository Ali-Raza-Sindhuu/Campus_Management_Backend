import { QueryTypes, type QueryInterface } from 'sequelize';
export async function up(q: QueryInterface): Promise<void> { await q.sequelize.query("INSERT IGNORE INTO roles (name, created_at, updated_at) VALUES ('EXAM_CONTROLLER', NOW(), NOW())", { type: QueryTypes.INSERT }); }
export async function down(): Promise<void> { /* role reference data is retained */ }
