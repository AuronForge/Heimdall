import {
  extractPatPrefix,
  generateScopedPat,
  verifyTokenHash,
} from '../../../shared/crypto.js';
import { NotFoundError } from '../../../shared/errors.js';
import type { MetricsRegistry } from '../../../shared/observability.js';
import type { CachePort } from '../../../shared/ports/cache.port.js';
import type { AuditLogPort } from '../../audit/ports/audit-log.port.js';
import type { PatRecord, PatRepositoryPort } from '../ports/pat-repository.port.js';

export interface CreatePatInput {
  orgId: string;
  userId: string;
  name: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter?: Record<string, string[]> | null;
  expiresInDays: number;
}

export interface CreatedPatView {
  id: string;
  orgId: string;
  name: string;
  tokenPrefix: string;
  plainToken: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter: Record<string, string[]> | null;
  expiresAt: string;
  createdAt: string;
}

export interface PatSummaryView {
  id: string;
  orgId: string;
  name: string;
  tokenPrefix: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter: Record<string, string[]> | null;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export type PatIntrospectResult =
  | { active: false; reason: string }
  | {
      active: true;
      patId: string;
      userId: string;
      orgId: string;
      modules: string[];
      roles: string[];
      scopes: string[];
      resourceFilter: Record<string, string[]> | null;
      expiresAt: string;
    };

export class PatService {
  constructor(
    private readonly repo: PatRepositoryPort,
    private readonly cache: CachePort,
    private readonly audit: AuditLogPort,
    private readonly cacheTtlSeconds: number = 15,
    private readonly metrics?: MetricsRegistry
  ) {}

  async create(input: CreatePatInput): Promise<CreatedPatView> {
    const generated = generateScopedPat();
    const expiresAt = new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000);

    const record = await this.repo.create({
      orgId: input.orgId,
      userId: input.userId,
      name: input.name,
      tokenPrefix: generated.tokenPrefix,
      tokenHash: generated.tokenHash,
      allowedModules: Array.from(new Set(input.allowedModules)),
      scopes: Array.from(new Set(input.scopes)),
      resourceFilter: input.resourceFilter ?? null,
      expiresAt,
    });

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.userId,
      eventType: 'pat.created',
      targetType: 'pat',
      targetId: record.id,
      metadata: {
        name: record.name,
        tokenPrefix: record.tokenPrefix,
        allowedModules: record.allowedModules,
        expiresAt: record.expiresAt.toISOString(),
      },
    });

    return {
      id: record.id,
      orgId: record.orgId,
      name: record.name,
      tokenPrefix: record.tokenPrefix,
      plainToken: generated.plainToken,
      allowedModules: record.allowedModules,
      scopes: record.scopes,
      resourceFilter: record.resourceFilter,
      expiresAt: record.expiresAt.toISOString(),
      createdAt: record.createdAt.toISOString(),
    };
  }

  async list(orgId: string, userId: string): Promise<PatSummaryView[]> {
    const records = await this.repo.listByUserAndOrg(orgId, userId);
    return records.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      name: r.name,
      tokenPrefix: r.tokenPrefix,
      allowedModules: r.allowedModules,
      scopes: r.scopes,
      resourceFilter: r.resourceFilter,
      lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
      expiresAt: r.expiresAt.toISOString(),
      revokedAt: r.revokedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async revoke(orgId: string, userId: string, patId: string): Promise<void> {
    const revoked = await this.repo.revoke(orgId, userId, patId);
    if (!revoked) {
      throw new NotFoundError(`PAT ${patId} not found in workspace ${orgId}`);
    }

    await this.cache.del(`pat:${revoked.tokenPrefix}`);

    await this.audit.record({
      orgId,
      actorUserId: userId,
      eventType: 'pat.revoked',
      targetType: 'pat',
      targetId: revoked.id,
      metadata: { tokenPrefix: revoked.tokenPrefix },
    });
  }

  async introspect(plainToken: string, targetModule?: string): Promise<PatIntrospectResult> {
    const prefix = extractPatPrefix(plainToken);
    if (!prefix) {
      this.metrics?.recordPatIntrospection('invalid_format');
      return { active: false, reason: 'invalid_format' };
    }

    const cacheKey = `pat:${prefix}`;
    let record = await this.cache.get<PatRecord>(cacheKey);
    if (!record) {
      record = await this.repo.findByPrefix(prefix);
      if (record) {
        await this.cache.set(cacheKey, record, this.cacheTtlSeconds);
      }
    }

    if (!record) {
      this.metrics?.recordPatIntrospection('not_found');
      return { active: false, reason: 'not_found' };
    }

    if (record.revokedAt) {
      this.metrics?.recordPatIntrospection('revoked');
      return { active: false, reason: 'revoked' };
    }

    const expiresAt = record.expiresAt instanceof Date ? record.expiresAt : new Date(record.expiresAt);
    if (expiresAt.getTime() <= Date.now()) {
      this.metrics?.recordPatIntrospection('expired');
      return { active: false, reason: 'expired' };
    }

    if (!verifyTokenHash(plainToken, record.tokenHash)) {
      this.metrics?.recordPatIntrospection('invalid_secret');
      return { active: false, reason: 'invalid_secret' };
    }

    if (targetModule && !record.allowedModules.includes(targetModule)) {
      this.metrics?.recordPatIntrospection('module_not_allowed');
      return { active: false, reason: 'module_not_allowed' };
    }

    this.metrics?.recordPatIntrospection('active');
    // Fire-and-forget last_used_at update
    this.repo.touchLastUsed(record.id).catch(() => {});

    return {
      active: true,
      patId: record.id,
      userId: record.userId,
      orgId: record.orgId,
      modules: record.allowedModules,
      roles: record.allowedModules.map((m) => `module:${m}`),
      scopes: record.scopes,
      resourceFilter: record.resourceFilter,
      expiresAt: expiresAt.toISOString(),
    };
  }
}
