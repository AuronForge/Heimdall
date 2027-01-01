import type { PgPool } from '../../../shared/db/postgres.js';
import type {
  CreatePatRecordInput,
  PatRecord,
  PatRepositoryPort,
} from '../ports/pat-repository.port.js';

interface PatRow {
  id: string;
  org_id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  token_hash: string;
  allowed_modules: string[];
  scopes: string[];
  resource_filter: Record<string, string[]> | null;
  last_used_at: Date | null;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

function mapRow(row: PatRow): PatRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    userId: row.user_id,
    name: row.name,
    tokenPrefix: row.token_prefix,
    tokenHash: row.token_hash,
    allowedModules: row.allowed_modules,
    scopes: row.scopes,
    resourceFilter: row.resource_filter,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

export class PostgresPatAdapter implements PatRepositoryPort {
  constructor(private readonly pool: PgPool) {}

  async create(input: CreatePatRecordInput): Promise<PatRecord> {
    const { rows } = await this.pool.query<PatRow>(
      `INSERT INTO personal_access_tokens (
         org_id, user_id, name, token_prefix, token_hash, allowed_modules, scopes, resource_filter, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       RETURNING *`,
      [
        input.orgId,
        input.userId,
        input.name,
        input.tokenPrefix,
        input.tokenHash,
        input.allowedModules,
        input.scopes,
        input.resourceFilter ? JSON.stringify(input.resourceFilter) : null,
        input.expiresAt,
      ]
    );
    return mapRow(rows[0]);
  }

  async findByPrefix(tokenPrefix: string): Promise<PatRecord | null> {
    const { rows } = await this.pool.query<PatRow>(
      'SELECT * FROM personal_access_tokens WHERE token_prefix = $1 LIMIT 1',
      [tokenPrefix]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async listByUserAndOrg(orgId: string, userId: string): Promise<PatRecord[]> {
    const { rows } = await this.pool.query<PatRow>(
      `SELECT * FROM personal_access_tokens
        WHERE org_id = $1 AND user_id = $2
        ORDER BY created_at DESC`,
      [orgId, userId]
    );
    return rows.map(mapRow);
  }

  async revoke(orgId: string, userId: string, patId: string): Promise<PatRecord | null> {
    const { rows } = await this.pool.query<PatRow>(
      `UPDATE personal_access_tokens
          SET revoked_at = NOW()
        WHERE id = $1 AND org_id = $2 AND user_id = $3 AND revoked_at IS NULL
       RETURNING *`,
      [patId, orgId, userId]
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async touchLastUsed(patId: string): Promise<void> {
    await this.pool.query(
      'UPDATE personal_access_tokens SET last_used_at = NOW() WHERE id = $1',
      [patId]
    );
  }
}
