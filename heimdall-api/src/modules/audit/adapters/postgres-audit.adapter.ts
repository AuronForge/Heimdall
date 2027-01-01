import type { PgPool } from '../../../shared/db/postgres.js';
import type {
  AuditEventInput,
  AuditLogFilter,
  AuditLogPort,
  AuditLogRecord,
} from '../ports/audit-log.port.js';

interface AuditRow {
  id: string;
  org_id: string;
  actor_user_id: string;
  actor_module: string | null;
  event_type: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

export class PostgresAuditAdapter implements AuditLogPort {
  constructor(private readonly pool: PgPool) {}

  async record(event: AuditEventInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_logs (
         org_id, actor_user_id, actor_module, event_type, target_type, target_id, metadata
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        event.orgId,
        event.actorUserId,
        event.actorModule ?? null,
        event.eventType,
        event.targetType ?? null,
        event.targetId ?? null,
        JSON.stringify(event.metadata ?? {}),
      ]
    );
  }

  async list(filter: AuditLogFilter = {}): Promise<AuditLogRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.orgId) {
      params.push(filter.orgId);
      conditions.push(`org_id = $${params.length}`);
    }
    if (filter.actorUserId) {
      params.push(filter.actorUserId);
      conditions.push(`actor_user_id = $${params.length}`);
    }
    if (filter.eventType) {
      params.push(filter.eventType);
      conditions.push(`event_type = $${params.length}`);
    }

    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    params.push(limit);

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.pool.query<AuditRow>(
      `SELECT id, org_id, actor_user_id, actor_module, event_type, target_type, target_id, metadata, created_at
         FROM audit_logs
         ${where}
        ORDER BY created_at DESC
        LIMIT $${params.length}`,
      params
    );

    return rows.map((r) => ({
      id: r.id,
      orgId: r.org_id,
      actorUserId: r.actor_user_id,
      actorModule: r.actor_module,
      eventType: r.event_type,
      targetType: r.target_type,
      targetId: r.target_id,
      metadata: r.metadata ?? {},
      createdAt: r.created_at,
    }));
  }
}
