import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AuthzService } from '../../modules/authz/application/authz.service.js';
import { ValidationError } from '../../shared/errors.js';
import {
  authenticateRequest,
  requireAnyRole,
  type TokenVerifier,
} from '../auth-context.js';

const checkItemSchema = z.object({
  org_id: z.string().min(1),
  user_id: z.string().min(1),
  module_id: z.string().min(1),
  resource_type: z.string().min(1),
  resource_id: z.string().min(1),
  action: z.string().min(1),
});

const checkBatchSchema = z.object({
  checks: z.array(checkItemSchema).min(1).max(100),
});

const createGrantSchema = z.object({
  org_id: z.string().min(1),
  user_id: z.string().min(1),
  module_id: z.string().min(1),
  resource_type: z.string().min(1),
  resource_id: z.string().min(1),
  action: z.string().min(1),
  effect: z.enum(['allow', 'deny']).default('allow'),
  expires_at: z.string().datetime().nullable().optional(),
});

const listGrantsQuerySchema = z.object({
  org_id: z.string().min(1),
  user_id: z.string().optional(),
  module_id: z.string().optional(),
  resource_type: z.string().optional(),
  resource_id: z.string().optional(),
});

function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerAuthzRoutes(
  app: FastifyInstance,
  authzService: AuthzService,
  verifyToken: TokenVerifier
) {
  app.post(
    '/v1/authz/check',
    {
      schema: {
        tags: ['AuthZ'],
        summary: 'Layer 2 PDP — verifica permissão por recurso específico',
      },
    },
    async (request) => {
      await authenticateRequest(request, verifyToken);
      const body = parseBody(checkItemSchema, request.body);

      const res = await authzService.check({
        orgId: body.org_id,
        userId: body.user_id,
        moduleId: body.module_id,
        resourceType: body.resource_type,
        resourceId: body.resource_id,
        action: body.action,
      });

      return {
        allowed: res.allowed,
        decision: res.decision,
        matched_grant_id: res.matchedGrantId,
        ttl_seconds: res.ttlSeconds,
      };
    }
  );

  app.post(
    '/v1/authz/check-batch',
    {
      schema: {
        tags: ['AuthZ'],
        summary: 'Layer 2 PDP — verifica até 100 permissões em lote',
      },
    },
    async (request) => {
      await authenticateRequest(request, verifyToken);
      const body = parseBody(checkBatchSchema, request.body);

      const results = await authzService.checkBatch(
        body.checks.map((c) => ({
          orgId: c.org_id,
          userId: c.user_id,
          moduleId: c.module_id,
          resourceType: c.resource_type,
          resourceId: c.resource_id,
          action: c.action,
        }))
      );

      return {
        results: results.map((res) => ({
          allowed: res.allowed,
          decision: res.decision,
          matched_grant_id: res.matchedGrantId,
          ttl_seconds: res.ttlSeconds,
        })),
      };
    }
  );

  app.post(
    '/v1/authz/grants',
    {
      schema: {
        tags: ['AuthZ'],
        summary: 'Cria ou atualiza permissão fina por recurso',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const body = parseBody(createGrantSchema, request.body);

      requireAnyRole(ctx, ['org:owner', 'org:admin', `${body.module_id}:admin`]);

      const record = await authzService.grant({
        orgId: body.org_id,
        userId: body.user_id,
        moduleId: body.module_id,
        resourceType: body.resource_type,
        resourceId: body.resource_id,
        action: body.action,
        effect: body.effect,
        grantedBy: ctx.userId,
        expiresAt: body.expires_at ? new Date(body.expires_at) : null,
      });

      return reply.status(201).send(record);
    }
  );

  app.get(
    '/v1/authz/grants',
    {
      schema: {
        tags: ['AuthZ'],
        summary: 'Lista permissões de recurso de um workspace',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const query = parseBody(listGrantsQuerySchema, request.query);

      requireAnyRole(ctx, ['org:owner', 'org:admin']);

      const grants = await authzService.list({
        orgId: query.org_id,
        userId: query.user_id,
        moduleId: query.module_id,
        resourceType: query.resource_type,
        resourceId: query.resource_id,
      });

      return { grants };
    }
  );

  app.delete(
    '/v1/authz/grants/:grantId',
    {
      schema: {
        tags: ['AuthZ'],
        summary: 'Revoga uma permissão de recurso com invalidação imediata de cache',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['org:owner', 'org:admin']);

      const params = request.params as { grantId: string };
      const query = request.query as { org_id?: string };
      const orgId = query.org_id || ctx.orgId;
      if (!orgId) {
        throw new ValidationError('org_id is required');
      }

      await authzService.revoke({
        orgId,
        grantId: params.grantId,
        actorUserId: ctx.userId,
      });

      return reply.status(204).send();
    }
  );
}
