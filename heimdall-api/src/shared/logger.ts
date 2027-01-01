import type { FastifyLoggerOptions } from 'fastify';
import type { PinoLoggerOptions } from 'fastify/types/logger.js';

export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  '*.password',
  '*.client_secret',
  '*.plainToken',
  '*.token',
  '*.access_token',
  '*.refresh_token',
];

export function buildLoggerOptions(level: string = 'info'): (FastifyLoggerOptions & PinoLoggerOptions) | false {
  if (level === 'silent') {
    return false;
  }

  return {
    level,
    base: {
      service: 'heimdall-api',
      hub: 'auronforge',
      env: process.env.NODE_ENV ?? 'development',
    },
    formatters: {
      level: (label: string) => ({ level: label }),
    },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
  };
}
