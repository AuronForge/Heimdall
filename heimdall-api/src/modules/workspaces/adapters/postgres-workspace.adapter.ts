import type { PgPool } from '../../../shared/db/postgres.js';
import type {
  CreateWorkspaceRecordInput,
  WorkspaceRecord,
  WorkspaceRepositoryPort,
  WorkspaceStatus,
  WorkspaceType,
} from '../ports/workspace-repository.port.js';

interface WorkspaceRow {
  org_id: string;
  slug: string;
  name: string;
  type: WorkspaceType;
  owner_user_id: string;
  status: WorkspaceStatus;
  created_at: Date;
  updated_at: Date;
  modules: string[] | null;
}

function mapRow(row: WorkspaceRow): WorkspaceRecord {
  return {
    orgId: row.org_id,
    slug: row.slug,
    name: row.name,
    type: row.type,
    ownerUserId: row.owner_user_id,
    status: row.status,
    modules: (row.modules ?? []).filter(Boolean),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const BASE_SELECT = `
  SELECT w.*,
         COALESCE(
           ARRAY_AGG(wm.module_id) FILTER (WHERE wm.enabled = TRUE),
           ARRAY[]::text[]
         ) AS modules
    FROM workspaces w
    LEFT JOIN workspace_modules wm ON wm.org_id = w.org_id
`;

export class PostgresWorkspaceAdapter implements WorkspaceRepositoryPort {
  constructor(private readonly pool: PgPool) {}

  async findById(orgId: string): Promise<WorkspaceRecord | null> {
    const { rows } = await this.pool.query<WorkspaceRow>(
      `${BASE_SELECT} WHERE w.org_id = $1 GROUP BY w.org_id`,
      [orgId]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async findPersonalByOwner(ownerUserId: string): Promise<WorkspaceRecord | null> {
    const { rows } = await this.pool.query<WorkspaceRow>(
      `${BASE_SELECT} WHERE w.owner_user_id = $1 AND w.type = 'personal' GROUP BY w.org_id LIMIT 1`,
      [ownerUserId]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async create(input: CreateWorkspaceRecordInput): Promise<WorkspaceRecord> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO workspaces (org_id, slug, name, type, owner_user_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.orgId, input.slug, input.name, input.type, input.ownerUserId]
      );

      for (const moduleId of input.modules) {
        await client.query(
          `INSERT INTO workspace_modules (org_id, module_id, enabled)
           VALUES ($1, $2, TRUE)
           ON CONFLICT (org_id, module_id) DO UPDATE SET enabled = TRUE`,
          [input.orgId, moduleId]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const created = await this.findById(input.orgId);
    if (!created) {
      throw new Error(`Failed to reload workspace ${input.orgId}`);
    }
    return created;
  }

  async replaceModules(orgId: string, modules: string[]): Promise<WorkspaceRecord | null> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM workspace_modules WHERE org_id = $1', [orgId]);
      for (const moduleId of modules) {
        await client.query(
          `INSERT INTO workspace_modules (org_id, module_id, enabled)
           VALUES ($1, $2, TRUE)`,
          [orgId, moduleId]
        );
      }
      await client.query('UPDATE workspaces SET updated_at = NOW() WHERE org_id = $1', [orgId]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    return this.findById(orgId);
  }
}
