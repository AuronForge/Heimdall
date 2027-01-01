export class HeimdallSdkError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 500) {
    super(message);
    this.name = 'HeimdallSdkError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class HeimdallUnauthorizedError extends HeimdallSdkError {
  constructor(message = 'Invalid or missing credentials', code = 'unauthorized') {
    super(code, message, 401);
    this.name = 'HeimdallUnauthorizedError';
  }
}

export class HeimdallForbiddenError extends HeimdallSdkError {
  constructor(message = 'Insufficient permissions', code = 'forbidden') {
    super(code, message, 403);
    this.name = 'HeimdallForbiddenError';
  }
}
