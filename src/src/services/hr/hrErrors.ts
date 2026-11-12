/** Business-rule failure with an HTTP status; the HR router error handler turns it into the standard envelope. */
export class HrError extends Error {
  constructor(message: string, public status = 400, public errors: unknown[] = [], public code?: string) { super(message); this.name = 'HrError'; }
}
export const notFoundError = (what: string): HrError => new HrError(`${what} not found`, 404);
export const conflictError = (message: string, errors: unknown[] = [], code?: string): HrError => new HrError(message, 409, errors, code);
export const forbiddenError = (message: string, code?: string): HrError => new HrError(message, 403, [], code);
