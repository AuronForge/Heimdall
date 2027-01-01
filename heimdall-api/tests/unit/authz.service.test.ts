import { describe, expect, it } from 'vitest';
import { AuthzService } from '../../src/modules/authz/application/authz.service.js';
import { evaluateGrants, type ResourceGrantRecord } from '../../src/modules/authz/domain/policy.js';
import type {
  PolicyCheckInput,
  PolicyEnginePort,
  ResourceGrantInput,
} from '../../src/modules/authz/ports/policy-engine.port.js';
import type { AuditEventInput, AuditLogPort } from '../../src/modules/audit/ports/audit-log.port.js';
import { InMemoryLruCacheAdapter } from '../../src/shared/adapters/in-memory-cache.adapter.js';

class InMemoryPolicyAdapter implements PolicyEnginePort {
  public grants: ResourceGrantRecord[] = [];
  public checkCalls = 0;

  async check(input: PolicyCheckInput) {
    this.checkCalls += 1;
    const matching = this.grants.filter(
      (g) =>
        g.orgId === input.orgId &&
        g.userId === input.userId &&
        g.moduleId === input.moduleId &&
        g.resourceType === input.resourceType &&
        (g.resourceId === input.resourceId || g.resourceId === '*') &&
        (g.action === input.action || g.action === '*')
    );
    return evaluateGrants(matching);
  }

  async grant(input: ResourceGrantInput): Promise<ResourceGrantRecord> {
    const record: ResourceGrantRecord = {
      id: `grant-${this.grants.length + 1}`,
      orgId: input.orgId,
      userId: input.userId,
      moduleId: input.moduleId,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      action: input.action,
      effect: input.effect,
      grantedBy: input.grantedBy,
      expiresAt: input.expiresAt ?? null,
      createdAt: new Date(),
    };
    this.grants.push(record);
    return record;
  }

  async revoke(input: { orgId: string; grantId: string }): Promise<ResourceGrantRecord | null> {
    const idx = this.grants.findIndex((g) => g.orgId === input.orgId && g.id === input.grantId);
    if (idx === -1) return null;
    const [removed] = this.grants.splice(idx, 1);
    return removed;
  }

  async listByOrg(input: { orgId: string }): Promise<ResourceGrantRecord[]> {
    return this.grants.filter((g) => g.orgId === input.orgId);
  }
}

class MemoryAudit implements AuditLogPort {
  public events: AuditEventInput[] = [];
  async record(event: AuditEventInput) {
    this.events.push(event);
  }
}

describe('AuthzService (Hexagonal PDP)', () => {
  it('permite publicar no Projeto X mas nega no Projeto Z e em outra empresa', async () => {
    const engine = new InMemoryPolicyAdapter();
    const cache = new InMemoryLruCacheAdapter();
    const audit = new MemoryAudit();
    const service = new AuthzService(engine, cache, audit, 10);

    await service.grant({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_x',
      action: 'publish',
      effect: 'allow',
      grantedBy: 'admin_1',
    });

    const allowed = await service.check({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_x',
      action: 'publish',
    });
    expect(allowed.allowed).toBe(true);

    const deniedOtherProject = await service.check({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_z',
      action: 'publish',
    });
    expect(deniedOtherProject.allowed).toBe(false);

    const deniedPersonalOrg = await service.check({
      orgId: 'org_personal_1',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_x',
      action: 'publish',
    });
    expect(deniedPersonalOrg.allowed).toBe(false);
  });

  it('deny explícito sempre vence allow e revogação invalida cache imediatamente', async () => {
    const engine = new InMemoryPolicyAdapter();
    const cache = new InMemoryLruCacheAdapter();
    const audit = new MemoryAudit();
    const service = new AuthzService(engine, cache, audit, 60);

    const allowGrant = await service.grant({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: '*',
      action: 'publish',
      effect: 'allow',
      grantedBy: 'admin_1',
    });

    // Popula cache
    const first = await service.check({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_secret',
      action: 'publish',
    });
    expect(first.allowed).toBe(true);
    expect(engine.checkCalls).toBe(1);

    // Segunda chamada usa cache
    await service.check({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_secret',
      action: 'publish',
    });
    expect(engine.checkCalls).toBe(1);

    // Adiciona deny explícito -> invalida cache
    await service.grant({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_secret',
      action: 'publish',
      effect: 'deny',
      grantedBy: 'admin_1',
    });

    const denied = await service.check({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      moduleId: 'minerva',
      resourceType: 'project',
      resourceId: 'proj_secret',
      action: 'publish',
    });
    expect(denied.allowed).toBe(false);
    expect(denied.decision).toBe('deny');

    // Revoga o grant allow -> invalida cache
    await service.revoke({
      orgId: 'org_empresa_a',
      grantId: allowGrant.id,
      actorUserId: 'admin_1',
    });
    expect(audit.events.some((e) => e.eventType === 'authz.grant.revoked')).toBe(true);
  });
});
