import { NotFoundError } from '../../../shared/errors.js';
import type { AuditLogPort } from '../../audit/ports/audit-log.port.js';
import type { IdentityProviderPort } from '../ports/identity-provider.port.js';
import type {
  WorkspaceRecord,
  WorkspaceRepositoryPort,
} from '../ports/workspace-repository.port.js';

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export class WorkspaceService {
  constructor(
    private readonly repo: WorkspaceRepositoryPort,
    private readonly idp: IdentityProviderPort,
    private readonly audit: AuditLogPort
  ) {}

  async ensurePersonalWorkspace(input: {
    userId: string;
    displayName?: string;
    defaultModules?: string[];
  }): Promise<WorkspaceRecord> {
    const existing = await this.repo.findPersonalByOwner(input.userId);
    if (existing) {
      return existing;
    }

    const shortId = slugify(input.userId).slice(-16) || 'user';
    const slug = `personal-${shortId}`;
    const name = input.displayName ? `${input.displayName} (Personal)` : `Personal (${shortId})`;
    const modules = Array.from(new Set(input.defaultModules ?? []));

    const { orgId } = await this.idp.createOrganization({ name, slug });
    if (modules.length > 0) {
      await this.idp.syncProjectGrant({ orgId, enabledModules: modules });
    }

    const workspace = await this.repo.create({
      orgId,
      slug,
      name,
      type: 'personal',
      ownerUserId: input.userId,
      modules,
    });

    await this.audit.record({
      orgId: workspace.orgId,
      actorUserId: input.userId,
      eventType: 'workspace.personal.created',
      targetType: 'workspace',
      targetId: workspace.orgId,
      metadata: { slug: workspace.slug, modules },
    });

    return workspace;
  }

  async createEnterpriseWorkspace(input: {
    name: string;
    slug?: string;
    ownerUserId: string;
    enabledModules: string[];
  }): Promise<WorkspaceRecord> {
    const slug = slugify(input.slug || input.name);
    const modules = Array.from(new Set(input.enabledModules));

    const { orgId } = await this.idp.createOrganization({ name: input.name, slug });
    if (modules.length > 0) {
      await this.idp.syncProjectGrant({ orgId, enabledModules: modules });
    }

    const workspace = await this.repo.create({
      orgId,
      slug,
      name: input.name,
      type: 'enterprise',
      ownerUserId: input.ownerUserId,
      modules,
    });

    await this.audit.record({
      orgId: workspace.orgId,
      actorUserId: input.ownerUserId,
      eventType: 'workspace.enterprise.created',
      targetType: 'workspace',
      targetId: workspace.orgId,
      metadata: { name: workspace.name, slug: workspace.slug, modules },
    });

    return workspace;
  }

  async syncModules(input: {
    orgId: string;
    enabledModules: string[];
    actorUserId: string;
  }): Promise<WorkspaceRecord> {
    const existing = await this.repo.findById(input.orgId);
    if (!existing) {
      throw new NotFoundError(`Workspace ${input.orgId} not found`);
    }

    const modules = Array.from(new Set(input.enabledModules));
    await this.idp.syncProjectGrant({ orgId: input.orgId, enabledModules: modules });

    const updated = await this.repo.replaceModules(input.orgId, modules);
    if (!updated) {
      throw new NotFoundError(`Workspace ${input.orgId} not found`);
    }

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      eventType: 'workspace.modules.synced',
      targetType: 'workspace',
      targetId: input.orgId,
      metadata: { modules },
    });

    return updated;
  }
}
