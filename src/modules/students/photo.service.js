import { unlink } from 'node:fs/promises';
import { privateFilePath, storePrivateImage } from '../../shared/files/storage.js';
import { audit } from '../identity/index.js';
import { exec, mustStudent, notFound, one, studentForUser } from './shared.js';

/** Student photo — docs/13 ST19: private file, one per student; replacing removes the old file. */

async function removeFile(fileId) {
  if (!fileId) return;
  const file = await one('SELECT path FROM files WHERE id = :fileId', { fileId });
  await exec('UPDATE students SET photo_file_id = NULL WHERE photo_file_id = :fileId', { fileId });
  await exec('DELETE FROM files WHERE id = :fileId', { fileId });
  if (file) await unlink(privateFilePath(file.path)).catch(() => {});
}

export async function savePhoto(studentId, file, actor) {
  const student = await mustStudent(studentId);
  const fileId = await storePrivateImage(file, { folder: 'student-photos', ownerType: 'student', field: 'photo' });
  await exec('UPDATE students SET photo_file_id = :fileId, version = version + 1 WHERE id = :id', { fileId, id: student.id });
  await removeFile(student.photoFileId);
  await audit({ userId: actor.userId, action: 'photo_upload', entityType: 'student', entityId: student.id, context: actor.context });
  return { id: student.id, hasPhoto: true };
}

export async function deletePhoto(studentId, actor) {
  const student = await mustStudent(studentId);
  if (!student.photoFileId) throw notFound('Photo');
  await removeFile(student.photoFileId);
  await audit({ userId: actor.userId, action: 'photo_delete', entityType: 'student', entityId: student.id, context: actor.context });
  return { id: student.id, hasPhoto: false };
}

/** Returns { absolute, mime } for streaming, or throws 404. */
export async function photoFile(studentId) {
  const row = await one('SELECT f.path, f.mime FROM students s JOIN files f ON f.id = s.photo_file_id WHERE s.id = :studentId', { studentId });
  if (!row) throw notFound('Photo');
  return { absolute: privateFilePath(row.path), mime: row.mime };
}

export async function ownPhotoFile(userId) {
  const student = await studentForUser(userId);
  return photoFile(student.id);
}
