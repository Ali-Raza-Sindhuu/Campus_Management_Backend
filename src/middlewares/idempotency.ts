import type { NextFunction, Request, Response } from 'express';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../db/connection.js';
import { requestHash } from '../lib/concurrency.js';
import { ConflictError } from '../lib/errors.js';

export async function idempotency(request: Request, response: Response, next: NextFunction): Promise<void> {
  const key = request.get('Idempotency-Key');
  if (!key || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) { next(); return; }
  const hash = requestHash(request.body);
  const userId = request.authenticatedUser?.id ?? null;
  const existing = await sequelize.query<{ request_hash: string; response_status: number | null; response_body: unknown }>(
    'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE `key`=:key AND expires_at > NOW()', { replacements: { key }, type: QueryTypes.SELECT });
  if (existing[0]) {
    if (existing[0].request_hash !== hash) throw new ConflictError('The idempotency key was already used with a different request body');
    if (existing[0].response_status == null) { response.status(409).json({ success: false, message: 'The idempotent request is already in progress', errors: [] }); return; }
    response.status(existing[0].response_status).json(existing[0].response_body); return;
  }
  try { await sequelize.query('INSERT INTO idempotency_keys (`key`, user_id, route, request_hash, expires_at) VALUES (:key,:userId,:route,:hash,DATE_ADD(NOW(), INTERVAL 24 HOUR))', { replacements: { key, userId, route: request.originalUrl, hash }, type: QueryTypes.INSERT }); }
  catch (error) { if ((error as { name?: string }).name === 'SequelizeUniqueConstraintError') { response.status(409).json({ success: false, message: 'The idempotent request is already in progress', errors: [] }); return; } throw error; }
  const originalJson = response.json.bind(response);
  response.json = ((body: unknown) => { void sequelize.query('UPDATE idempotency_keys SET response_status=:status,response_body=:body WHERE `key`=:key', { replacements: { status: response.statusCode, body: JSON.stringify(body), key }, type: QueryTypes.UPDATE }); return originalJson(body); }) as typeof response.json;
  next();
}
