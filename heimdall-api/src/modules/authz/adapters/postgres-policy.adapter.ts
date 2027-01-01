import type { PgPool } from '../../../shared/db/postgres.js';
import {
  evaluateGrants,
  type PolicyEvaluationResult,
  type ResourceGrantRecord,
} from '../domain/policy.js';
import type {
  PolicyCheckInput,
  PolicyEnginePort,
  ResourceGrantInput,
} from '../ports/policy-engine.port.js';

interface GrantRow {
  id: string;
  org_id: string;
  user_id: string;
  module_id: string;
  resource_type: string;
  resource_id: string;
  action: string;
  effect: 'allow' | 'deny';
  granted_by: string;
  expires_at: Date | null;
  created_at: Date;
}

function mapRow(row: GrantRow): ResourceGrantRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    userId: row.user_id,
    moduleId: row.module_id,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    action: row.action,
    effect: row.effect,
    grantedBy: row.granted_by,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

export class PostgresPolicyAdapter implements PolicyEnginePort {
  constructor(private readonly pool: PgPool) {}

  async check(input: PolicyCheckInput): Promise<PolicyEvaluationResult> {
    const { rows } = await this.pool.query<GrantRow>(
      `SELECT id, org_id, user_id, module_id, resource_type, resource_id, action, effect, granted_by, expires_at, created_at
         FROM resource_grants
        WHERE org_id = $1
          AND user_id = $2
          AND module_id = $3
          AND resource_type = $4
          AND resource_id IN ($5, '*')
          AND action IN ($6, '*')
          AND (expires_at IS NULL OR expires_at > NOW())`,
      [
        input.orgId,
        input.userId,
        input.moduleId,
        input.resourceType,
        input.resourceId,
        input.action,
      ]
    );

    return evaluateGrants(rows.map(mapRow));
  }

  async grant(input: ResourceGrantInput): Promise<ResourceGrantRecord> {
    const { rows } = await this.pool.query<GrantRow>(
      `INSERT INTO resource_grants (
         org_id, user_id, module_id, resource_type, resource_id, action, effect, granted_by, expires_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (org_id, user_id, module_id, resource_type, resource_id, action)
       DO UPDATE SET
         effect = EXCLUDED.effect,
         granted_by = EXCLUDED.granted_by,
         expires_at = EXCLUDED.expires_at
       RETURNING id, org_id, user_id, module_id, resource_type, resource_id, action, effect, granted_by, expires_at, created_at`,
      [
        input.orgId,
        input.userId,
        input.moduleId,
        input.resourceType,
        input.resourceId,
        input.action,
        input.effect,
        input.grantedBy,
        input.expiresAt ?? null,
      ]
    );

    return mapRow(rows[0]);
  }

  async revoke(input: { orgId: string; grantId: string }): Promise<ResourceGrantRecord | null> {
    const { rows } = await this.pool.query<GrantRow>(
      `DELETE FROM resource_grants
        WHERE org_id = $1 AND id = $2
       RETURNING id, org_id, user_id, module_id, resource_type, resource_id, action, effect, granted_by, expires_at, created_at`,
      [input.orgId, input.grantId]
    );

    return rows[0] ? mapRow(rows[0]) : null;
  }

  async listByOrg(input: {
    orgId: string;
    userId?: string;
    moduleId?: string;
    resourceType?: string;
    resourceId?: string;
  }): Promise<ResourceGrantRecord[]> {
    const conditions: string[] = ['org_id = $1'];
    const params: unknown[] = [input.orgId];

    if (input.userId) {
      params.push(input.userId);
      conditions.push(`user_id = $${params.length}`);
    }
    if (input.moduleId) {
      params.push(input.moduleId);
      conditions.push(`module_id = $${params.length}`);
    }
    if (input.resourceType) {
      params.push(input.resourceType);
      conditions.push(`resource_type = $${params.length}`);
    }
    if (input.resourceId) {
      params.push(input.resourceId);
      conditions.push(`resource_id = $${params.length}`);
    }

    const { rows } = await this.pool.query<GrantRow>(
      `SELECT id, org_id, user_id, module_id, resource_type, resource_id, action, effect, granted_by, expires_at, created_at
         FROM resource_grants
        WHERE ${conditions.join(' AND ')}
        ORDER BY created_at DESC
        LIMIT 200`,
      params
    );

    return rows.map(mapRow);
  }
}
