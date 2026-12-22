import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { config } from '../../config/env.js';
import { AppError } from '../errors/AppError.js';
import { insertRow } from '../db/query.js';

const PDF_SIGNATURE = Buffer.from('%PDF-');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Multer instance keeping uploads in memory so they are validated before touching disk. */
export const memoryUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.storage.maxFileSize, files: 1 } });
export const memoryImageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });

/** Validates a PDF upload by its bytes (not only its extension) and stores it privately. Returns files.id. */
export async function storePrivatePdf(file, { folder, ownerType }, transaction) {
  if (!file) throw new AppError(422, 'VALIDATION_FAILED', 'Please attach your CV', [{ path: 'cv', message: 'CV (PDF) is required' }]);
  if (!file.buffer.subarray(0, 5).equals(PDF_SIGNATURE)) {
    throw new AppError(422, 'VALIDATION_FAILED', 'The CV must be a PDF file', [{ path: 'cv', message: 'Only PDF files are accepted' }]);
  }
  const publicId = randomUUID();
  const relative = path.join(folder, `${publicId}.pdf`);
  const absolute = path.resolve(config.storage.directory, relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, file.buffer, { flag: 'wx' });
  return insertRow('files', {
    publicId, disk: 'private', path: relative.replaceAll('\\', '/'), originalName: file.originalname.slice(0, 255), mime: 'application/pdf',
    sizeBytes: file.size, sha256: createHash('sha256').update(file.buffer).digest('hex'), ownerType,
  }, transaction);
}

/** Validates common raster image signatures and stores the image beneath the public media root. */
export async function storePublicFacultyImage(file) {
  if (!file) throw new AppError(422, 'VALIDATION_FAILED', 'Choose a faculty hero image', [{ path: 'heroImage', message: 'Choose an image file' }]);

  const buffer = file.buffer;
  let extension;
  if (buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) extension = 'png';
  else if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) extension = 'jpg';
  else if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') extension = 'webp';
  else throw new AppError(422, 'VALIDATION_FAILED', 'Choose a valid JPG, PNG or WEBP image', [{ path: 'heroImage', message: 'Only JPG, PNG and WEBP images are accepted' }]);

  const filename = `${randomUUID()}.${extension}`;
  const relative = path.join('faculties', filename);
  const absolute = path.resolve(config.storage.publicDirectory, relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, buffer, { flag: 'wx' });
  return { heroImageUrl: `/media/${relative.replaceAll('\\', '/')}` };
}

/** Detects JPG / PNG / WEBP from the bytes; returns the extension or null. */
export function imageExtension(buffer) {
  if (!buffer?.length) return null;
  if (buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}
const IMAGE_MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Stores a personal image (e.g. a student photo) privately — never under /media. Returns files.id. */
export async function storePrivateImage(file, { folder, ownerType, field = 'photo' }, transaction) {
  const extension = imageExtension(file?.buffer);
  if (!file) throw new AppError(422, 'VALIDATION_FAILED', 'Choose a photo', [{ path: field, message: 'Choose an image file' }]);
  if (!extension) throw new AppError(422, 'VALIDATION_FAILED', 'Choose a JPG, PNG or WEBP image', [{ path: field, message: 'Only JPG, PNG and WEBP images are accepted' }]);
  const publicId = randomUUID();
  const relative = path.join(folder, `${publicId}.${extension}`);
  const absolute = path.resolve(config.storage.directory, relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, file.buffer, { flag: 'wx' });
  return insertRow('files', {
    publicId, disk: 'private', path: relative.replaceAll('\\', '/'), originalName: (file.originalname || `${field}.${extension}`).slice(0, 255), mime: IMAGE_MIME[extension],
    sizeBytes: file.size, sha256: createHash('sha256').update(file.buffer).digest('hex'), ownerType,
  }, transaction);
}

/** Absolute path of a private file, refusing anything that would escape the private root. */
export function privateFilePath(relative) {
  const root = path.resolve(config.storage.directory);
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(root + path.sep)) throw new AppError(404, 'NOT_FOUND', 'File not found.');
  return absolute;
}
