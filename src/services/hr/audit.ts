import { QueryTypes, type Transaction } from 'sequelize';
import { hrSequelize as sequelize } from '../../db/hrConnection.js';

/** Writes to the existing audit_logs table. Never pass sensitive values in metadata (names and masked values only). */
export async function audit(actorUserId: number | null, action: string, entityType: string, entityId: number | string | null, metadata: Record<string, unknown> = {}, transaction?: Transaction): Promise<void> {
  await sequelize.query('INSERT INTO audit_logs (actor_user_id, action, entity_type, entity_id, metadata, created_at) VALUES (:actor, :action, :entityType, :entityId, :metadata, NOW())', {
    replacements: { actor: actorUserId, action, entityType, entityId: entityId == null ? null : String(entityId), metadata: JSON.stringify(metadata) }, type: QueryTypes.INSERT, transaction,
  });
}
