import type { PgPool } from '../../../shared/db/postgres.js';
import type {
  AccessRequestRecord,
  AccessRequestRepositoryPort,
  AccessRequestStatus,
  AccessRequestType,
  CreateAccessRequestInput,
} from '../ports/access-request-repository.port.js';

interface AccessRequestRow {
  id: string;
  org_id: string;
  requested_by: string;
  request_type: AccessRequestType;
  payload: Record<string, unknown>;
  justification: string | null;
  status: AccessRequestStatus;
  reviewed_by: string | null;
  review_note: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

function mapRow(row: AccessRequestRow): AccessRequestRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    requestedBy: row.requested_by,
    requestType: row.request_type,
    payload: row.payload ?? {},
    justification: row.justification,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewNote: row.review_note,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
  };
}

export class PostgresAccessRequestAdapter implements AccessRequestRepositoryPort {
  constructor(private readonly pool: PgPool) {}

  async create(input: CreateAccessRequestInput): Promise<AccessRequestRecord> {
    const { rows } = await this.pool.query<AccessRequestRow>(
      `INSERT INTO access_requests (org_id, requested_by, request_type, payload, justification)
       VALUES ($1, $2, $3, $4::jsonb, $5)
       RETURNING *`,
      [
        input.orgId,
        input.requestedBy,
        input.requestType,
        JSON.stringify(input.payload),
        input.justification ?? null,
      ]
    );
    return mapRow(rows[0]);
  }

  async findById(requestId: string): Promise<AccessRequestRecord | null> {
    const { rows } = await this.pool.query<AccessRequestRow>(
      'SELECT * FROM access_requests WHERE id = $1 LIMIT 1',
      [requestId]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async list(filter: { orgId?: string; status?: AccessRequestStatus }): Promise<AccessRequestRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.orgId) {
      params.push(filter.orgId);
      conditions.push(`org_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.pool.query<AccessRequestRow>(
      `SELECT * FROM access_requests ${where} ORDER BY created_at DESC LIMIT 200`,
      params
    );
    return rows.map(mapRow);
  }

  async updateDecision(input: {
    requestId: string;
    status: 'approved' | 'rejected';
    reviewedBy: string;
    reviewNote?: string | null;
  }): Promise<AccessRequestRecord | null> {
    const { rows } = await this.pool.query<AccessRequestRow>(
      `UPDATE access_requests
          SET status = $2,
              reviewed_by = $3,
              review_note = $4,
              reviewed_at = NOW()
        WHERE id = $1 AND status = 'pending'
       RETURNING *`,
      [input.requestId, input.status, input.reviewedBy, input.reviewNote ?? null]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }
}
