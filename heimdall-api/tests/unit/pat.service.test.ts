import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogPort } from '../../src/modules/audit/ports/audit-log.port.js';
import { PatService } from '../../src/modules/pats/application/pat.service.js';
import type {
  CreatePatRecordInput,
  PatRecord,
  PatRepositoryPort,
} from '../../src/modules/pats/ports/pat-repository.port.js';
import { InMemoryLruCacheAdapter } from '../../src/shared/adapters/in-memory-cache.adapter.js';

class InMemoryPatRepo implements PatRepositoryPort {
  public items: PatRecord[] = [];

  async create(input: CreatePatRecordInput): Promise<PatRecord> {
    const rec: PatRecord = {
      id: `pat-${this.items.length + 1}`,
      ...input,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(),
    };
    this.items.push(rec);
    return rec;
  }

  async findByPrefix(tokenPrefix: string): Promise<PatRecord | null> {
    return this.items.find((i) => i.tokenPrefix === tokenPrefix) ?? null;
  }

  async listByUserAndOrg(orgId: string, userId: string): Promise<PatRecord[]> {
    return this.items.filter((i) => i.orgId === orgId && i.userId === userId);
  }

  async revoke(orgId: string, userId: string, patId: string): Promise<PatRecord | null> {
    const item = this.items.find((i) => i.id === patId && i.orgId === orgId && i.userId === userId);
    if (!item || item.revokedAt) return null;
    item.revokedAt = new Date();
    return item;
  }

  async touchLastUsed(patId: string): Promise<void> {
    const item = this.items.find((i) => i.id === patId);
    if (item) item.lastUsedAt = new Date();
  }
}

class MemoryAudit implements AuditLogPort {
  public events: AuditEventInput[] = [];
  async record(event: AuditEventInput) {
    this.events.push(event);
  }
}

describe('PatService (Scoped PATs para MCP Local / CLI)', () => {
  it('emite PAT hmd_live_*, valida por módulo permitido e bloqueia após revogação', async () => {
    const repo = new InMemoryPatRepo();
    const cache = new InMemoryLruCacheAdapter();
    const audit = new MemoryAudit();
    const service = new PatService(repo, cache, audit, 60);

    const created = await service.create({
      orgId: 'org_empresa_a',
      userId: 'user_1',
      name: 'Minerva MCP Local',
      allowedModules: ['minerva'],
      scopes: ['minerva:read', 'minerva:publish'],
      resourceFilter: { 'minerva:project': ['proj_x'] },
      expiresInDays: 30,
    });

    expect(created.plainToken.startsWith('hmd_live_')).toBe(true);

    // Introspecção válida para minerva
    const ok = await service.introspect(created.plainToken, 'minerva');
    expect(ok.active).toBe(true);
    if (ok.active) {
      expect(ok.orgId).toBe('org_empresa_a');
      expect(ok.modules).toEqual(['minerva']);
    }

    // Bloqueia acesso ao ultron (módulo não autorizado no PAT)
    const wrongModule = await service.introspect(created.plainToken, 'ultron');
    expect(wrongModule.active).toBe(false);
    if (!wrongModule.active) {
      expect(wrongModule.reason).toBe('module_not_allowed');
    }

    // Revogação imediata limpa cache
    await service.revoke('org_empresa_a', 'user_1', created.id);
    const afterRevoke = await service.introspect(created.plainToken, 'minerva');
    expect(afterRevoke.active).toBe(false);
    if (!afterRevoke.active) {
      expect(afterRevoke.reason).toBe('revoked');
    }
  });
});
