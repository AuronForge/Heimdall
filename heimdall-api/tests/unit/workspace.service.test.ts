import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogPort } from '../../src/modules/audit/ports/audit-log.port.js';
import { WorkspaceService } from '../../src/modules/workspaces/application/workspace.service.js';
import type { IdentityProviderPort } from '../../src/modules/workspaces/ports/identity-provider.port.js';
import type {
  CreateWorkspaceRecordInput,
  WorkspaceRecord,
  WorkspaceRepositoryPort,
} from '../../src/modules/workspaces/ports/workspace-repository.port.js';

class InMemoryWorkspaceRepo implements WorkspaceRepositoryPort {
  public items: WorkspaceRecord[] = [];

  async findById(orgId: string) {
    return this.items.find((w) => w.orgId === orgId) ?? null;
  }

  async findPersonalByOwner(ownerUserId: string) {
    return this.items.find((w) => w.ownerUserId === ownerUserId && w.type === 'personal') ?? null;
  }

  async create(input: CreateWorkspaceRecordInput): Promise<WorkspaceRecord> {
    const rec: WorkspaceRecord = {
      ...input,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.push(rec);
    return rec;
  }

  async replaceModules(orgId: string, modules: string[]): Promise<WorkspaceRecord | null> {
    const rec = this.items.find((w) => w.orgId === orgId);
    if (!rec) return null;
    rec.modules = modules;
    rec.updatedAt = new Date();
    return rec;
  }
}

class FakeIdp implements IdentityProviderPort {
  public createdOrgs: Array<{ orgId: string; name: string }> = [];
  public syncedGrants: Array<{ orgId: string; enabledModules: string[] }> = [];

  async createOrganization(input: { name: string; slug: string }) {
    const orgId = `org_${this.createdOrgs.length + 1}`;
    this.createdOrgs.push({ orgId, name: input.name });
    return { orgId };
  }

  async syncProjectGrant(input: { orgId: string; enabledModules: string[] }) {
    this.syncedGrants.push(input);
  }
}

class MemoryAudit implements AuditLogPort {
  public events: AuditEventInput[] = [];
  async record(event: AuditEventInput) {
    this.events.push(event);
  }
}

describe('WorkspaceService (Tenancy Híbrido Pessoal + Empresas)', () => {
  it('cria Workspace Pessoal idempotente e separa do Workspace Empresarial', async () => {
    const repo = new InMemoryWorkspaceRepo();
    const idp = new FakeIdp();
    const audit = new MemoryAudit();
    const service = new WorkspaceService(repo, idp, audit);

    const p1 = await service.ensurePersonalWorkspace({
      userId: 'user_42',
      displayName: 'Eduardo',
      defaultModules: ['ultron'],
    });
    const p2 = await service.ensurePersonalWorkspace({
      userId: 'user_42',
      displayName: 'Eduardo',
    });

    expect(p1.orgId).toBe(p2.orgId);
    expect(p1.type).toBe('personal');
    expect(p1.modules).toEqual(['ultron']);
    expect(idp.createdOrgs).toHaveLength(1);

    const emp = await service.createEnterpriseWorkspace({
      name: 'Empresa A',
      ownerUserId: 'user_42',
      enabledModules: ['ultron', 'minerva', 'jarvis'],
    });

    expect(emp.type).toBe('enterprise');
    expect(emp.orgId).not.toBe(p1.orgId);
    expect(emp.modules).toEqual(['ultron', 'minerva', 'jarvis']);

    const updated = await service.syncModules({
      orgId: emp.orgId,
      enabledModules: ['ultron', 'minerva', 'jarvis', 'pandora', 'alexandria'],
      actorUserId: 'user_42',
    });
    expect(updated.modules).toHaveLength(5);
  });
});
