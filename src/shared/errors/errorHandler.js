import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { UniqueConstraintError } from 'sequelize';
import { ZodError } from 'zod';
import { AppError } from './AppError.js';
import './validationMessages.js';
import { logger } from '../lib/logger.js';

export function notFoundHandler(_request, response) {
  response.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Route not found', errors: [] });
}

export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof AppError) {
    response.status(error.status).json({ success: false, code: error.code, message: error.message, errors: error.errors });
    return;
  }
  if (error instanceof ZodError) {
    const errors = error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
    response.status(422).json({ success: false, code: 'VALIDATION_FAILED', message: 'Please correct the highlighted fields', errors });
    return;
  }
  if (error instanceof multer.MulterError) {
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    response.status(tooLarge ? 413 : 400).json({
      success: false,
      code: tooLarge ? 'FILE_TOO_LARGE' : 'BAD_REQUEST',
      message: tooLarge ? 'The file is larger than the allowed size' : 'Invalid file upload',
      errors: [],
    });
    return;
  }
  if (error instanceof UniqueConstraintError) {
    response.status(409).json({ success: false, code: 'DUPLICATE', message: 'A record with the same unique value already exists', errors: [] });
    return;
  }
  if (error?.type === 'entity.parse.failed') {
    response.status(400).json({ success: false, code: 'BAD_REQUEST', message: 'Malformed JSON body', errors: [] });
    return;
  }
  const requestId = request.id ?? randomUUID();
  logger.error(`Unhandled error ${requestId}`, error);
  response.status(500).json({ success: false, code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.', errors: [], requestId });
}
