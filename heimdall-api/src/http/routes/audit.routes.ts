import type { FastifyInstance } from 'fastify';
import type { AuditLogPort } from '../../modules/audit/ports/audit-log.port.js';
import {
  authenticateRequest,
  requireAnyRole,
  type TokenVerifier,
} from '../auth-context.js';

export function registerAuditRoutes(
  app: FastifyInstance,
  auditLog: AuditLogPort,
  verifyToken: TokenVerifier
) {
  app.get(
    '/v1/audit',
    {
      schema: {
        tags: ['Audit'],
        summary: 'Consulta trilha de auditoria multi-tenant (filtrada por org_id, ator ou evento)',
      },
    },
    async (request) => {
      const ctx = await authenticateRequest(request, verifyToken);
      requireAnyRole(ctx, ['platform:super_admin', 'org:owner', 'org:admin']);

      const query = request.query as {
        org_id?: string;
        actor_user_id?: string;
        event_type?: string;
        limit?: string;
      };

      const isSuperAdmin = ctx.roles.includes('platform:super_admin');
      const orgId = isSuperAdmin ? query.org_id : ctx.orgId;
      const limit = query.limit ? Number(query.limit) : 50;

      const events = auditLog.list
        ? await auditLog.list({
            orgId,
            actorUserId: query.actor_user_id,
            eventType: query.event_type,
            limit: Number.isFinite(limit) ? limit : 50,
          })
        : [];

      return { events };
    }
  );
}
