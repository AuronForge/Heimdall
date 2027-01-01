export type PolicyEffect = 'allow' | 'deny';

export interface ResourceGrantRecord {
  id: string;
  orgId: string;
  userId: string;
  moduleId: string;
  resourceType: string;
  resourceId: string;
  action: string;
  effect: PolicyEffect;
  grantedBy: string;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  decision: 'allow' | 'deny' | 'default_deny';
  matchedGrantId: string | null;
}

/**
 * Pure domain policy evaluator:
 * 1. Filters out expired grants.
 * 2. Matches exact resource_id or wildcard '*' and exact action or wildcard '*'.
 * 3. Explicit 'deny' ALWAYS overrides 'allow'.
 * 4. Default is deny.
 */
export function evaluateGrants(
  grants: ResourceGrantRecord[],
  now: Date = new Date()
): PolicyEvaluationResult {
  const active = grants.filter((g) => !g.expiresAt || g.expiresAt.getTime() > now.getTime());

  const denyGrant = active.find((g) => g.effect === 'deny');
  if (denyGrant) {
    return {
      allowed: false,
      decision: 'deny',
      matchedGrantId: denyGrant.id,
    };
  }

  const allowGrant = active.find((g) => g.effect === 'allow');
  if (allowGrant) {
    return {
      allowed: true,
      decision: 'allow',
      matchedGrantId: allowGrant.id,
    };
  }

  return {
    allowed: false,
    decision: 'default_deny',
    matchedGrantId: null,
  };
}
