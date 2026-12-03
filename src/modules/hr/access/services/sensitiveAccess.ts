import type { Request } from 'express';
import { SensitiveAccessLog } from '../../people/models/foundation.js';

/** Records that someone viewed salary, bank, unmasked identity, medical or disciplinary data. */
export async function logSensitiveAccess(request: Request, entry: { resourceType: string; resourceId: number | string | null; fieldGroup: 'SALARY' | 'BANK' | 'IDENTITY' | 'MEDICAL' | 'DISCIPLINARY'; action: string }): Promise<void> {
  const actorUserId = request.authenticatedUser?.id; if (!actorUserId) return;
  await SensitiveAccessLog.create({ actorUserId, resourceType: entry.resourceType, resourceId: entry.resourceId == null ? null : String(entry.resourceId), fieldGroup: entry.fieldGroup, action: entry.action, ip: (request.ip ?? '').slice(0, 64) });
}
