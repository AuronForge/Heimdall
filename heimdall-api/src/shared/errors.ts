export class HeimdallError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(code: string, message: string, statusCode = 500, details?: unknown) {
    super(message);
    this.name = 'HeimdallError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class UnauthorizedError extends HeimdallError {
  constructor(message = 'Authentication required', details?: unknown) {
    super('unauthorized', message, 401, details);
  }
}

export class ForbiddenError extends HeimdallError {
  constructor(message = 'Insufficient permissions', details?: unknown) {
    super('forbidden', message, 403, details);
  }
}

export class NotFoundError extends HeimdallError {
  constructor(message = 'Resource not found', details?: unknown) {
    super('not_found', message, 404, details);
  }
}

export class ConflictError extends HeimdallError {
  constructor(message = 'Resource conflict', details?: unknown) {
    super('conflict', message, 409, details);
  }
}

export class ValidationError extends HeimdallError {
  constructor(message = 'Validation failed', details?: unknown) {
    super('validation_error', message, 400, details);
  }
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  errors?: unknown;
}

export function toProblemDetails(err: HeimdallError): ProblemDetails {
  return {
    type: `https://heimdall.auronforge.ai/errors/${err.code}`,
    title: err.code.replace(/_/g, ' '),
    status: err.statusCode,
    detail: err.message,
    code: err.code,
    ...(err.details !== undefined ? { errors: err.details } : {}),
  };
}
