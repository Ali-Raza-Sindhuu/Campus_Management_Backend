import type { Request, Response } from 'express';
import { Op } from 'sequelize';
import { Notification } from '../models/admissionWorkflow.js';

function ownerId(request: Request): number | null {
  return request.authenticatedUser?.id ?? request.admissionAccount?.userId ?? null;
}

export async function listNotifications(request: Request, response: Response): Promise<void> {
  const userId = ownerId(request);
  if (!userId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const unreadOnly = request.query.unreadOnly === 'true';
  const notifications = await Notification.findAll({
    where: { userId, ...(unreadOnly ? { readAt: { [Op.is]: null } } : {}) },
    order: [['createdAt', 'DESC']],
    limit: 100,
  });
  response.json({ success: true, message: 'Notifications retrieved', data: notifications });
}

export async function markNotificationRead(request: Request, response: Response): Promise<void> {
  const userId = ownerId(request);
  if (!userId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  const notification = await Notification.findOne({ where: { id: Number(request.params.id), userId } });
  if (!notification) { response.status(404).json({ success: false, message: 'Notification not found', errors: [] }); return; }
  await notification.update({ readAt: new Date() });
  response.json({ success: true, message: 'Notification marked as read', data: notification });
}

export async function markAllNotificationsRead(request: Request, response: Response): Promise<void> {
  const userId = ownerId(request);
  if (!userId) { response.status(401).json({ success: false, message: 'Authentication required', errors: [] }); return; }
  await Notification.update({ readAt: new Date() }, { where: { userId, readAt: { [Op.is]: null } } });
  response.json({ success: true, message: 'Notifications marked as read', data: null });
}
