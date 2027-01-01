import type { PolicyEffect, PolicyEvaluationResult, ResourceGrantRecord } from '../domain/policy.js';

export interface PolicyCheckInput {
  orgId: string;
  userId: string;
  moduleId: string;
  resourceType: string;
  resourceId: string;
  action: string;
}

export interface ResourceGrantInput {
  orgId: string;
  userId: string;
  moduleId: string;
  resourceType: string;
  resourceId: string;
  action: string;
  effect: PolicyEffect;
  grantedBy: string;
  expiresAt?: Date | null;
}

export interface PolicyEnginePort {
  check(input: PolicyCheckInput): Promise<PolicyEvaluationResult>;
  grant(input: ResourceGrantInput): Promise<ResourceGrantRecord>;
  revoke(input: { orgId: string; grantId: string }): Promise<ResourceGrantRecord | null>;
  listByOrg(input: {
    orgId: string;
    userId?: string;
    moduleId?: string;
    resourceType?: string;
    resourceId?: string;
  }): Promise<ResourceGrantRecord[]>;
}
