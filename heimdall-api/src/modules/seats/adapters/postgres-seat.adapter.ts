import type { PgPool } from '../../../shared/db/postgres.js';
import { ForbiddenError, HeimdallError } from '../../../shared/errors.js';
import type {
  SeatAssignmentRecord,
  SeatQuotaSummary,
  SeatRepositoryPort,
} from '../ports/seat-repository.port.js';

interface SeatRow {
  id: string;
  org_id: string;
  module_id: string;
  user_id: string;
  assigned_by: string;
  assigned_at: Date;
}

function mapSeat(row: SeatRow): SeatAssignmentRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    moduleId: row.module_id,
    userId: row.user_id,
    assignedBy: row.assigned_by,
    assignedAt: row.assigned_at,
  };
}

export class PostgresSeatAdapter implements SeatRepositoryPort {
  constructor(private readonly pool: PgPool) {}

  async setModuleQuota(input: {
    orgId: string;
    moduleId: string;
    enabled: boolean;
    maxSeats: number;
  }): Promise<SeatQuotaSummary> {
    await this.pool.query(
      `INSERT INTO workspace_modules (org_id, module_id, enabled, max_seats)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, module_id)
       DO UPDATE SET enabled = EXCLUDED.enabled, max_seats = EXCLUDED.max_seats`,
      [input.orgId, input.moduleId, input.enabled, input.maxSeats]
    );

    const summaries = await this.getSummaryByOrg(input.orgId);
    const found = summaries.find((s) => s.moduleId === input.moduleId);
    if (!found) {
      throw new HeimdallError('internal_error', 'Failed to load updated seat quota', 500);
    }
    return found;
  }

  async getSummaryByOrg(orgId: string): Promise<SeatQuotaSummary[]> {
    const { rows } = await this.pool.query<{
      org_id: string;
      module_id: string;
      enabled: boolean;
      max_seats: number;
      assigned_user_ids: string[] | null;
    }>(
      `SELECT wm.org_id,
              wm.module_id,
              wm.enabled,
              wm.max_seats,
              COALESCE(
                ARRAY_AGG(msa.user_id) FILTER (WHERE msa.user_id IS NOT NULL),
                ARRAY[]::text[]
              ) AS assigned_user_ids
         FROM workspace_modules wm
         LEFT JOIN module_seat_assignments msa
           ON msa.org_id = wm.org_id AND msa.module_id = wm.module_id
        WHERE wm.org_id = $1
        GROUP BY wm.org_id, wm.module_id, wm.enabled, wm.max_seats
        ORDER BY wm.module_id`,
      [orgId]
    );

    return rows.map((r) => {
      const assigned = (r.assigned_user_ids ?? []).filter(Boolean);
      return {
        orgId: r.org_id,
        moduleId: r.module_id,
        enabled: r.enabled,
        maxSeats: r.max_seats,
        usedSeats: assigned.length,
        availableSeats: Math.max(0, r.max_seats - assigned.length),
        assignedUserIds: assigned,
      };
    });
  }

  async assignSeat(input: {
    orgId: string;
    moduleId: string;
    userId: string;
    assignedBy: string;
  }): Promise<SeatAssignmentRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Row-level lock prevents concurrent seat over-allocation
      const modRes = await client.query<{ enabled: boolean; max_seats: number }>(
        `SELECT enabled, max_seats
           FROM workspace_modules
          WHERE org_id = $1 AND module_id = $2
          FOR UPDATE`,
        [input.orgId, input.moduleId]
      );

      if (modRes.rows.length === 0 || !modRes.rows[0].enabled) {
        throw new ForbiddenError(
          `Workspace "${input.orgId}" does not have module "${input.moduleId}" enabled`
        );
      }

      const existing = await client.query<SeatRow>(
        `SELECT * FROM module_seat_assignments
          WHERE org_id = $1 AND module_id = $2 AND user_id = $3`,
        [input.orgId, input.moduleId, input.userId]
      );
      if (existing.rows.length > 0) {
        await client.query('COMMIT');
        return mapSeat(existing.rows[0]);
      }

      const countRes = await client.query<{ used: number }>(
        `SELECT COUNT(*)::int AS used
           FROM module_seat_assignments
          WHERE org_id = $1 AND module_id = $2`,
        [input.orgId, input.moduleId]
      );

      const used = countRes.rows[0].used;
      const maxSeats = modRes.rows[0].max_seats;
      if (used >= maxSeats) {
        throw new HeimdallError(
          'seat_limit_reached',
          `Seat limit reached for module "${input.moduleId}" (${used}/${maxSeats} seats in use). Request a seat upgrade.`,
          403,
          { moduleId: input.moduleId, usedSeats: used, maxSeats }
        );
      }

      const inserted = await client.query<SeatRow>(
        `INSERT INTO module_seat_assignments (org_id, module_id, user_id, assigned_by)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [input.orgId, input.moduleId, input.userId, input.assignedBy]
      );

      await client.query('COMMIT');
      return mapSeat(inserted.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeSeat(input: {
    orgId: string;
    moduleId: string;
    userId: string;
  }): Promise<SeatAssignmentRecord | null> {
    const { rows } = await this.pool.query<SeatRow>(
      `DELETE FROM module_seat_assignments
        WHERE org_id = $1 AND module_id = $2 AND user_id = $3
       RETURNING *`,
      [input.orgId, input.moduleId, input.userId]
    );
    return rows[0] ? mapSeat(rows[0]) : null;
  }
}
