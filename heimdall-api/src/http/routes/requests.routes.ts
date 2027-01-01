import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AccessRequestService } from '../../modules/requests/application/access-request.service.js';
import { ValidationError } from '../../shared/errors.js';
import {
  authenticateRequest,
  requireAnyRole,
  type TokenVerifier,
} from '../auth-context.js';

const createRequestSchema = z.object({
  org_id: z.string().min(1).optional(),
  request_type: z.enum(['new_user', 'module_access', 'seat_upgrade', 'resource_permission']),
  payload: z.record(z.unknown()).default({}),
  justification: z.string().max(1000).nullable().optional(),
});

const reviewRequestSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  review_note: z.string().max(1000).nullable().optional(),
});

function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerAccessRequestRoutes(
  app: FastifyInstance,
  requestService: AccessRequestService,
  verifyToken: TokenVerifier
) {
  app.post(
    '/v1/access-requests',
    {
      schema: {
        tags: ['AccessRequests'],
        summary: 'Empresa solicita novo usuário, upgrade de assentos, novo módulo ou permissão',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      const body = parseBody(createRequestSchema, request.body);
      const orgId = body.org_id || ctx.orgId;
      if (!orgId) {
        throw new ValidationError('org_id is required');
      }

      const created = await requestService.submit({
        orgId,
        requestedBy: ctx.userId,
        requestType: body.request_type,
        payload: body.payload,
        justification: body.justification ?? null,
      });

      return reply.status(201).send(created);
    }
  );

  app.get(
    '/v1/access-requests',
    {
      schema: {
        tags: ['AccessRequests'],
        summary: 'Lista fila de solicitações (global para platform:super_admin, ou filtrada por org_id)',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin', 'org:owner', 'org:admin']);

      const query = request.query as { org_id?: string; status?: 'pending' | 'approved' | 'rejected' };
      const isSuperAdmin = ctx.roles.includes('platform:super_admin');
      const orgId = isSuperAdmin ? query.org_id : ctx.orgId;

      const requests = await requestService.list({
        orgId,
        status: query.status,
      });

      return { requests };
    }
  );

  app.post(
    '/v1/access-requests/:requestId/review',
    {
      schema: {
        tags: ['AccessRequests'],
        summary: 'Aprova ou rejeita uma solicitação de acesso (exclusivo platform:super_admin)',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin']);

      const { requestId } = request.params as { requestId: string };
      const body = parseBody(reviewRequestSchema, request.body);

      return requestService.review({
        requestId,
        decision: body.decision,
        reviewedBy: ctx.userId,
        reviewNote: body.review_note ?? null,
      });
    }
  );
}
