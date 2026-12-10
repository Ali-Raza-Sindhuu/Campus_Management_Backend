import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { sequelize } from '../../../../db/connection.js';
import { updateWithVersion } from '../../../../lib/concurrency.js';
import { audit } from '../../../../services/admission/auditLog.js';
import { logger } from '../../../../lib/logger.js';
import { publicUser } from '../services/authService.js';

const avatarDirectory = resolve(process.cwd(), 'storage', 'private', 'admin-avatars');
const avatarPrefix = 'private-avatar:';
const versionSchema = z.object({ version: z.coerce.number().int().nonnegative() }).strict();
const contentTypes = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
} as const;

export async function uploadAdminAvatar(request: Request, response: Response): Promise<void> {
  const user = request.authenticatedUser;
  if (!user) {
    response.status(401).json({ success: false, message: 'Authentication required', errors: [] });
    return;
  }

  const parsed = versionSchema.safeParse(request.body);
  if (!parsed.success || !request.file) {
    response.status(422).json({ success: false, message: 'A valid image file and profile version are required', errors: parsed.success ? [] : parsed.error.issues });
    return;
  }

  const extension = imageExtension(request.file.mimetype, request.file.buffer);
  if (!extension) {
    response.status(422).json({ success: false, message: 'Upload a valid JPEG, PNG, or WebP image', errors: [] });
    return;
  }

  const filename = `${randomUUID()}${extension}`;
  const filePath = resolve(avatarDirectory, filename);
  if (!filePath.startsWith(`${avatarDirectory}${sep}`)) {
    response.status(500).json({ success: false, message: 'Invalid avatar storage path', errors: [] });
    return;
  }

  const previousFilename = storedFilename(user.avatarUrl);
  const avatarUrl = `${avatarPrefix}${filename}`;
  try {
    await mkdir(avatarDirectory, { recursive: true });
    await writeFile(filePath, request.file.buffer, { flag: 'wx', mode: 0o600 });
    await sequelize.transaction(async (transaction) => {
      await updateWithVersion(user, parsed.data.version, { avatarUrl }, transaction);
      await audit(user.id, 'ADMIN_AVATAR_UPDATED', 'User', user.id, { mimeType: request.file?.mimetype }, transaction);
    });
  } catch (error) {
    await removeAvatarFile(filePath);
    throw error;
  }

  if (previousFilename && previousFilename !== filename) {
    await removeAvatarFile(resolve(avatarDirectory, previousFilename));
  }

  response.status(201).json({
    success: true,
    message: 'Profile photo uploaded',
    data: {
      user: {
        ...publicUser(user, request.authenticatedRole),
        avatarUrl: user.avatarUrl,
        version: user.version,
        createdAt: user.createdAt.toISOString(),
      },
    },
  });
}

export async function getAdminAvatar(request: Request, response: Response): Promise<void> {
  const user = request.authenticatedUser;
  if (!user) {
    response.status(401).json({ success: false, message: 'Authentication required', errors: [] });
    return;
  }

  const filename = storedFilename(user.avatarUrl);
  if (!filename) {
    response.status(404).json({ success: false, message: 'Profile photo not found', errors: [] });
    return;
  }

  const filePath = resolve(avatarDirectory, filename);
  if (!filePath.startsWith(`${avatarDirectory}${sep}`)) {
    response.status(404).json({ success: false, message: 'Profile photo not found', errors: [] });
    return;
  }

  let contents: Buffer;
  try {
    contents = await readFile(filePath);
  } catch (error) {
    if (isMissingFile(error)) {
      response.status(404).json({ success: false, message: 'Profile photo not found', errors: [] });
      return;
    }
    throw error;
  }

  const extension = filename.slice(filename.lastIndexOf('.')) as keyof typeof contentTypes;
  response.setHeader('Content-Type', contentTypes[extension]);
  response.setHeader('Cache-Control', 'private, max-age=300');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.send(contents);
}

function imageExtension(mimeType: string, buffer: Buffer): keyof typeof contentTypes | null {
  if (mimeType === 'image/jpeg' && buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return '.jpg';
  }
  if (mimeType === 'image/png' && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return '.png';
  }
  if (mimeType === 'image/webp' && buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return '.webp';
  }
  return null;
}

function storedFilename(avatarUrl: string | null) {
  if (!avatarUrl?.startsWith(avatarPrefix)) return null;
  const filename = avatarUrl.slice(avatarPrefix.length);
  return /^[\da-f-]{36}\.(?:jpg|png|webp)$/i.test(filename) ? filename : null;
}

async function removeAvatarFile(filePath: string) {
  try {
    await unlink(filePath);
  } catch (error) {
    if (!isMissingFile(error)) logger.warn('Unable to remove an admin avatar file.', error);
  }
}

function isMissingFile(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
