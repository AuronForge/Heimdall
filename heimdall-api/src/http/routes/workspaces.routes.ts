import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { WorkspaceService } from '../../modules/workspaces/application/workspace.service.js';
import { ValidationError } from '../../shared/errors.js';
import {
  authenticateRequest,
  requireAnyRole,
  type TokenVerifier,
} from '../auth-context.js';

const personalWorkspaceSchema = z.object({
  display_name: z.string().min(1).max(100).optional(),
  default_modules: z.array(z.string().min(1)).optional(),
});

const enterpriseWorkspaceSchema = z.object({
  name: z.string().min(2).max(120),
  slug: z.string().min(2).max(80).optional(),
  enabled_modules: z.array(z.string().min(1)).default([]),
});

const syncModulesSchema = z.object({
  enabled_modules: z.array(z.string().min(1)),
});

function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerWorkspaceRoutes(
  app: FastifyInstance,
  workspaceService: WorkspaceService,
  verifyToken: TokenVerifier
) {
  app.post(
    '/v1/workspaces/personal',
    {
      schema: {
        tags: ['Workspaces'],
        summary: 'Garante (idempotente) o Workspace Pessoal isolado do usuário',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const body = parseBody(personalWorkspaceSchema, request.body ?? {});

      const workspace = await workspaceService.ensurePersonalWorkspace({
        userId: ctx.userId,
        displayName: body.display_name,
        defaultModules: body.default_modules,
      });

      return reply.status(200).send(workspace);
    }
  );

  app.post(
    '/v1/workspaces',
    {
      schema: {
        tags: ['Workspaces'],
        summary: 'Cria um Workspace Empresarial (Organization no Zitadel)',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const body = parseBody(enterpriseWorkspaceSchema, request.body);

      const workspace = await workspaceService.createEnterpriseWorkspace({
        name: body.name,
        slug: body.slug,
        ownerUserId: ctx.userId,
        enabledModules: body.enabled_modules,
      });

      return reply.status(201).send(workspace);
    }
  );

  app.put(
    '/v1/workspaces/:orgId/modules',
    {
      schema: {
        tags: ['Workspaces'],
        summary: 'Sincroniza módulos contratados do Workspace (Project Grant no Zitadel)',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['org:owner', 'org:admin']);

      const params = request.params as { orgId: string };
      const body = parseBody(syncModulesSchema, request.body);

      return workspaceService.syncModules({
        orgId: params.orgId,
        enabledModules: body.enabled_modules,
        actorUserId: ctx.userId,
      });
    }
  );
}
