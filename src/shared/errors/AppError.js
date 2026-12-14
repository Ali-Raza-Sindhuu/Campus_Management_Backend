/** Error codes and HTTP statuses come from docs/03-API_AND_ACCESS_CONTROL.md §4. */
export class AppError extends Error {
  constructor(status, code, message, errors = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}

export const notFound = (message = 'Not found') => new AppError(404, 'NOT_FOUND', message);
export const badRequest = (message = 'Bad request') => new AppError(400, 'BAD_REQUEST', message);
