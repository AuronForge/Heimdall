import type { CachePort } from '../../../shared/ports/cache.port.js';
import { NotFoundError } from '../../../shared/errors.js';
import type { MetricsRegistry } from '../../../shared/observability.js';
import type { AuditLogPort } from '../../audit/ports/audit-log.port.js';
import type { PolicyEvaluationResult, ResourceGrantRecord } from '../domain/policy.js';
import type {
  PolicyCheckInput,
  PolicyEnginePort,
  ResourceGrantInput,
} from '../ports/policy-engine.port.js';

export interface CheckResponse extends PolicyEvaluationResult {
  ttlSeconds: number;
}

export class AuthzService {
  constructor(
    private readonly policyEngine: PolicyEnginePort,
    private readonly cache: CachePort,
    private readonly audit: AuditLogPort,
    private readonly cacheTtlSeconds: number = 10,
    private readonly metrics?: MetricsRegistry
  ) {}

  private buildCacheKey(input: PolicyCheckInput): string {
    return `authz:${input.orgId}:${input.userId}:${input.moduleId}:${input.resourceType}:${input.resourceId}:${input.action}`;
  }

  async check(input: PolicyCheckInput): Promise<CheckResponse> {
    const cacheKey = this.buildCacheKey(input);
    const cached = await this.cache.get<PolicyEvaluationResult>(cacheKey);
    if (cached) {
      this.metrics?.recordAuthzCache('hit');
      this.metrics?.recordAuthzDecision(input.moduleId, cached.decision);
      return { ...cached, ttlSeconds: this.cacheTtlSeconds };
    }

    this.metrics?.recordAuthzCache('miss');
    const result = await this.policyEngine.check(input);
    await this.cache.set(cacheKey, result, this.cacheTtlSeconds);
    this.metrics?.recordAuthzDecision(input.moduleId, result.decision);

    return { ...result, ttlSeconds: this.cacheTtlSeconds };
  }

  async checkBatch(inputs: PolicyCheckInput[]): Promise<CheckResponse[]> {
    return Promise.all(inputs.map((item) => this.check(item)));
  }

  async grant(input: ResourceGrantInput): Promise<ResourceGrantRecord> {
    const record = await this.policyEngine.grant(input);
    await this.cache.delByPrefix(`authz:${input.orgId}:${input.userId}:`);

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.grantedBy,
      eventType: 'authz.grant.upserted',
      targetType: `${input.moduleId}:${input.resourceType}`,
      targetId: input.resourceId,
      metadata: {
        grantId: record.id,
        userId: input.userId,
        action: input.action,
        effect: input.effect,
        expiresAt: input.expiresAt?.toISOString() ?? null,
      },
    });

    return record;
  }

  async revoke(input: { orgId: string; grantId: string; actorUserId: string }): Promise<void> {
    const revoked = await this.policyEngine.revoke({
      orgId: input.orgId,
      grantId: input.grantId,
    });

    if (!revoked) {
      throw new NotFoundError(`Grant ${input.grantId} not found in workspace ${input.orgId}`);
    }

    await this.cache.delByPrefix(`authz:${input.orgId}:${revoked.userId}:`);

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      eventType: 'authz.grant.revoked',
      targetType: `${revoked.moduleId}:${revoked.resourceType}`,
      targetId: revoked.resourceId,
      metadata: {
        grantId: revoked.id,
        userId: revoked.userId,
        action: revoked.action,
      },
    });
  }

  async list(input: {
    orgId: string;
    userId?: string;
    moduleId?: string;
    resourceType?: string;
    resourceId?: string;
  }): Promise<ResourceGrantRecord[]> {
    return this.policyEngine.listByOrg(input);
  }
}
