export class ConflictError extends Error { status = 409; constructor(message: string) { super(message); this.name = 'ConflictError'; } }
export class ForbiddenError extends Error { status = 403; constructor(message: string) { super(message); this.name = 'ForbiddenError'; } }
export class NotFoundError extends Error { status = 404; constructor(message: string) { super(message); this.name = 'NotFoundError'; } }
