import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PatService } from '../../modules/pats/application/pat.service.js';
import { ValidationError } from '../../shared/errors.js';
import { authenticateRequest, type TokenVerifier } from '../auth-context.js';

const createPatSchema = z.object({
  name: z.string().min(2).max(100),
  allowed_modules: z.array(z.string().min(1)).min(1),
  scopes: z.array(z.string().min(1)).default([]),
  resource_filter: z.record(z.array(z.string().min(1))).nullable().optional(),
  expires_in_days: z.number().int().min(1).max(365).default(30),
});

const introspectSchema = z.object({
  token: z.string().min(10),
  target_module: z.string().min(1).optional(),
});

function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerPatRoutes(
  app: FastifyInstance,
  patService: PatService,
  verifyToken: TokenVerifier
) {
  app.post(
    '/v1/pats',
    {
      schema: {
        tags: ['PATs'],
        summary: 'Emite Scoped PAT (hmd_live_*) vinculado ao org_id ativo do usuário',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      if (!ctx.orgId) {
        throw new ValidationError('Active workspace (org_id) is required in token');
      }
      const body = parseBody(createPatSchema, request.body);

      const created = await patService.create({
        orgId: ctx.orgId,
        userId: ctx.userId,
        name: body.name,
        allowedModules: body.allowed_modules,
        scopes: body.scopes,
        resourceFilter: body.resource_filter ?? null,
        expiresInDays: body.expires_in_days,
      });

      return reply.status(201).send(created);
    }
  );

  app.get(
    '/v1/pats',
    {
      schema: {
        tags: ['PATs'],
        summary: 'Lista PATs do usuário no workspace ativo',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      if (!ctx.orgId) {
        throw new ValidationError('Active workspace (org_id) is required in token');
      }
      const pats = await patService.list(ctx.orgId, ctx.userId);
      return { pats };
    }
  );

  app.delete(
    '/v1/pats/:patId',
    {
      schema: {
        tags: ['PATs'],
        summary: 'Revoga um PAT imediatamente',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      if (!ctx.orgId) {
        throw new ValidationError('Active workspace (org_id) is required in token');
      }
      const params = request.params as { patId: string };
      await patService.revoke(ctx.orgId, ctx.userId, params.patId);
      return reply.status(204).send();
    }
  );

  app.post(
    '/v1/pats/introspect',
    {
      schema: {
        tags: ['PATs'],
        summary: 'Introspecção de Scoped PAT para SDKs MCP (TS e Python)',
      },
    },
    async (request) => {
      await authenticateRequest(request, verifyToken);
      const body = parseBody(introspectSchema, request.body);
      const res = await patService.introspect(body.token, body.target_module);

      if (!res.active) {
        return { active: false, reason: res.reason };
      }

      return {
        active: true,
        pat_id: res.patId,
        user_id: res.userId,
        org_id: res.orgId,
        modules: res.modules,
        roles: res.roles,
        scopes: res.scopes,
        resource_filter: res.resourceFilter,
        expires_at: res.expiresAt,
      };
    }
  );
}
