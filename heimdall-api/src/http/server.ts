import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { AccountService } from '../modules/account/application/account.service.js';
import type { AuditLogPort } from '../modules/audit/ports/audit-log.port.js';
import type { AuthzService } from '../modules/authz/application/authz.service.js';
import type { PatService } from '../modules/pats/application/pat.service.js';
import type { AccessRequestService } from '../modules/requests/application/access-request.service.js';
import type { SeatService } from '../modules/seats/application/seat.service.js';
import type { WorkspaceService } from '../modules/workspaces/application/workspace.service.js';
import { HeimdallError, toProblemDetails } from '../shared/errors.js';
import { buildLoggerOptions } from '../shared/logger.js';
import { MetricsRegistry } from '../shared/observability.js';
import type { TokenVerifier } from './auth-context.js';
import { registerAccountRoutes } from './routes/account.routes.js';
import { registerAuditRoutes } from './routes/audit.routes.js';
import { registerAuthzRoutes } from './routes/authz.routes.js';
import { registerHealthRoutes } from './routes/health.routes.js';
import { registerPatRoutes } from './routes/pats.routes.js';
import { registerAccessRequestRoutes } from './routes/requests.routes.js';
import { registerSeatRoutes } from './routes/seats.routes.js';
import { registerWorkspaceRoutes } from './routes/workspaces.routes.js';

export interface ServerDependencies {
  authzService: AuthzService;
  patService: PatService;
  workspaceService: WorkspaceService;
  seatService?: SeatService;
  accessRequestService?: AccessRequestService;
  accountService?: AccountService;
  auditLog?: AuditLogPort;
  verifyToken: TokenVerifier;
  checkDb?: () => Promise<boolean>;
  checkCache?: () => Promise<boolean>;
  metrics?: MetricsRegistry;
  logLevel?: string;
  rateLimit?: {
    enabled?: boolean;
    max?: number;
    timeWindow?: number;
  };
}

export async function buildServer(deps: ServerDependencies): Promise<FastifyInstance> {
  const metrics = deps.metrics ?? new MetricsRegistry();

  const app = Fastify({
    logger: buildLoggerOptions(deps.logLevel ?? 'info'),
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && incoming.trim() ? incoming.trim() : crypto.randomUUID();
    },
  });

  app.addHook('onRequest', async (request, reply) => {
    (request as { _startTime?: number })._startTime = performance.now();
    reply.header('x-request-id', request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    const start = (request as { _startTime?: number })._startTime;
    const durationMs = start !== undefined ? performance.now() - start : 0;
    const route = request.routeOptions?.url || request.url.split('?')[0];
    metrics.recordHttpRequest(request.method, route, reply.statusCode, durationMs);
  });

  await app.register(cors, { origin: true });

  if (deps.rateLimit?.enabled !== false) {
    await app.register(rateLimit, {
      max: deps.rateLimit?.max ?? 120,
      timeWindow: deps.rateLimit?.timeWindow ?? 60_000,
      errorResponseBuilder: (_req, context) =>
        new HeimdallError(
          'rate_limit_exceeded',
          `Rate limit exceeded (${context.max} requests per ${context.after}). Retry shortly.`,
          429
        ),
    });
  }

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Heimdall Control & Authorization API',
        description: 'Identity Control Plane, Layer 2 Resource AuthZ PDP and Scoped PATs for AuronForge AI Hub',
        version: '0.1.0',
      },
      servers: [{ url: 'http://localhost:8080', description: 'Local Gateway (Caddy)' }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/v1/docs',
  });

  // RFC 9457 Problem Details error handler
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof HeimdallError) {
      return reply
        .status(err.statusCode)
        .header('content-type', 'application/problem+json')
        .send(toProblemDetails(err));
    }

    app.log.error(err);
    return reply
      .status(500)
      .header('content-type', 'application/problem+json')
      .send({
        type: 'https://heimdall.auronforge.ai/errors/internal_error',
        title: 'internal error',
        status: 500,
        detail: 'An unexpected error occurred',
        code: 'internal_error',
      });
  });

  registerHealthRoutes(app, {
    checkDb: deps.checkDb,
    checkCache: deps.checkCache,
    metrics,
  });
  registerAuthzRoutes(app, deps.authzService, deps.verifyToken);
  registerPatRoutes(app, deps.patService, deps.verifyToken);
  registerWorkspaceRoutes(app, deps.workspaceService, deps.verifyToken);
  if (deps.seatService) {
    registerSeatRoutes(app, deps.seatService, deps.verifyToken);
  }
  if (deps.accessRequestService) {
    registerAccessRequestRoutes(app, deps.accessRequestService, deps.verifyToken);
  }
  if (deps.auditLog) {
    registerAuditRoutes(app, deps.auditLog, deps.verifyToken);
  }
  if (deps.accountService) {
    registerAccountRoutes(app, deps.accountService, deps.verifyToken);
  }

  return app;
}
