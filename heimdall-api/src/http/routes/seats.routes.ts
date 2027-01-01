import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SeatService } from '../../modules/seats/application/seat.service.js';
import { ValidationError } from '../../shared/errors.js';
import {
  authenticateRequest,
  requireAnyRole,
  type TokenVerifier,
} from '../auth-context.js';

const setQuotaSchema = z.object({
  enabled: z.boolean().default(true),
  max_seats: z.number().int().min(0).max(100_000),
});

const assignSeatSchema = z.object({
  user_id: z.string().min(1),
});

function parseBody<T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new ValidationError('Invalid request payload', parsed.error.flatten());
  }
  return parsed.data;
}

export function registerSeatRoutes(
  app: FastifyInstance,
  seatService: SeatService,
  verifyToken: TokenVerifier
) {
  app.get(
    '/v1/workspaces/:orgId/seats',
    {
      schema: {
        tags: ['Seats'],
        summary: 'Lista cota e uso de assentos por módulo no workspace',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin', 'org:owner', 'org:admin']);
      const { orgId } = request.params as { orgId: string };
      const seats = await seatService.getSummary(orgId);
      return { seats };
    }
  );

  app.put(
    '/v1/workspaces/:orgId/modules/:moduleId/quota',
    {
      schema: {
        tags: ['Seats'],
        summary: 'Define limite contratado de assentos (max_seats) — exclusivo platform:super_admin',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin']);

      const { orgId, moduleId } = request.params as { orgId: string; moduleId: string };
      const body = parseBody(setQuotaSchema, request.body);

      return seatService.setModuleQuota({
        orgId,
        moduleId,
        enabled: body.enabled,
        maxSeats: body.max_seats,
        actorUserId: ctx.userId,
      });
    }
  );

  app.post(
    '/v1/workspaces/:orgId/modules/:moduleId/seats',
    {
      schema: {
        tags: ['Seats'],
        summary: 'Atribui 1 assento do módulo a um usuário (com trava transacional de max_seats)',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin', 'org:owner', 'org:admin']);

      const { orgId, moduleId } = request.params as { orgId: string; moduleId: string };
      const body = parseBody(assignSeatSchema, request.body);

      const assignment = await seatService.assignSeat({
        orgId,
        moduleId,
        userId: body.user_id,
        assignedBy: ctx.userId,
      });

      return reply.status(201).send(assignment);
    }
  );

  app.delete(
    '/v1/workspaces/:orgId/modules/:moduleId/seats/:userId',
    {
      schema: {
        tags: ['Seats'],
        summary: 'Libera o assento de um usuário no módulo',
      },
    },
    async (request, reply) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin', 'org:owner', 'org:admin']);

      const { orgId, moduleId, userId } = request.params as {
        orgId: string;
        moduleId: string;
        userId: string;
      };

      await seatService.revokeSeat({
        orgId,
        moduleId,
        userId,
        actorUserId: ctx.userId,
      });

      return reply.status(204).send();
    }
  );
}
