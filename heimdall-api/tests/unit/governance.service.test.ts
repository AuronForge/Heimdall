import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogPort } from '../../src/modules/audit/ports/audit-log.port.js';
import { AccessRequestService } from '../../src/modules/requests/application/access-request.service.js';
import type {
  AccessRequestRecord,
  AccessRequestRepositoryPort,
  AccessRequestStatus,
  CreateAccessRequestInput,
} from '../../src/modules/requests/ports/access-request-repository.port.js';
import { SeatService } from '../../src/modules/seats/application/seat.service.js';
import type {
  SeatAssignmentRecord,
  SeatQuotaSummary,
  SeatRepositoryPort,
} from '../../src/modules/seats/ports/seat-repository.port.js';
import { ConflictError, HeimdallError } from '../../src/shared/errors.js';

class InMemorySeatRepo implements SeatRepositoryPort {
  private quotas = new Map<string, { enabled: boolean; maxSeats: number }>();
  private assignments: SeatAssignmentRecord[] = [];

  private key(orgId: string, moduleId: string) {
    return `${orgId}:${moduleId}`;
  }

  async setModuleQuota(input: { orgId: string; moduleId: string; enabled: boolean; maxSeats: number }) {
    this.quotas.set(this.key(input.orgId, input.moduleId), {
      enabled: input.enabled,
      maxSeats: input.maxSeats,
    });
    const list = await this.getSummaryByOrg(input.orgId);
    return list.find((s) => s.moduleId === input.moduleId)!;
  }

  async getSummaryByOrg(orgId: string): Promise<SeatQuotaSummary[]> {
    const out: SeatQuotaSummary[] = [];
    for (const [k, q] of this.quotas.entries()) {
      const [o, m] = k.split(':');
      if (o !== orgId) continue;
      const users = this.assignments.filter((a) => a.orgId === o && a.moduleId === m).map((a) => a.userId);
      out.push({
        orgId: o,
        moduleId: m,
        enabled: q.enabled,
        maxSeats: q.maxSeats,
        usedSeats: users.length,
        availableSeats: Math.max(0, q.maxSeats - users.length),
        assignedUserIds: users,
      });
    }
    return out;
  }

  async assignSeat(input: { orgId: string; moduleId: string; userId: string; assignedBy: string }) {
    const q = this.quotas.get(this.key(input.orgId, input.moduleId));
    if (!q || !q.enabled) {
      throw new HeimdallError('forbidden', 'Module not enabled', 403);
    }
    const existing = this.assignments.find(
      (a) => a.orgId === input.orgId && a.moduleId === input.moduleId && a.userId === input.userId
    );
    if (existing) return existing;

    const used = this.assignments.filter((a) => a.orgId === input.orgId && a.moduleId === input.moduleId).length;
    if (used >= q.maxSeats) {
      throw new HeimdallError('seat_limit_reached', `Limit ${used}/${q.maxSeats}`, 403);
    }

    const rec: SeatAssignmentRecord = {
      id: `seat-${this.assignments.length + 1}`,
      ...input,
      assignedAt: new Date(),
    };
    this.assignments.push(rec);
    return rec;
  }

  async revokeSeat(input: { orgId: string; moduleId: string; userId: string }) {
    const idx = this.assignments.findIndex(
      (a) => a.orgId === input.orgId && a.moduleId === input.moduleId && a.userId === input.userId
    );
    if (idx === -1) return null;
    const [removed] = this.assignments.splice(idx, 1);
    return removed;
  }
}

class InMemoryRequestRepo implements AccessRequestRepositoryPort {
  private items: AccessRequestRecord[] = [];

  async create(input: CreateAccessRequestInput): Promise<AccessRequestRecord> {
    const rec: AccessRequestRecord = {
      id: `req-${this.items.length + 1}`,
      orgId: input.orgId,
      requestedBy: input.requestedBy,
      requestType: input.requestType,
      payload: input.payload,
      justification: input.justification ?? null,
      status: 'pending',
      reviewedBy: null,
      reviewNote: null,
      reviewedAt: null,
      createdAt: new Date(),
    };
    this.items.push(rec);
    return rec;
  }

  async findById(id: string) {
    return this.items.find((i) => i.id === id) ?? null;
  }

  async list(filter: { orgId?: string; status?: AccessRequestStatus }) {
    return this.items.filter(
      (i) => (!filter.orgId || i.orgId === filter.orgId) && (!filter.status || i.status === filter.status)
    );
  }

  async updateDecision(input: {
    requestId: string;
    status: 'approved' | 'rejected';
    reviewedBy: string;
    reviewNote?: string | null;
  }) {
    const item = this.items.find((i) => i.id === input.requestId);
    if (!item || item.status !== 'pending') return null;
    item.status = input.status;
    item.reviewedBy = input.reviewedBy;
    item.reviewNote = input.reviewNote ?? null;
    item.reviewedAt = new Date();
    return item;
  }
}

class MemoryAudit implements AuditLogPort {
  public events: AuditEventInput[] = [];
  async record(e: AuditEventInput) {
    this.events.push(e);
  }
}

describe('Governance: Seat Limits & Access Requests', () => {
  it('trava atribuição ao atingir max_seats e libera assento após revogação', async () => {
    const repo = new InMemorySeatRepo();
    const audit = new MemoryAudit();
    const service = new SeatService(repo, audit);

    await service.setModuleQuota({
      orgId: 'org_empresa_a',
      moduleId: 'ultron',
      enabled: true,
      maxSeats: 2,
      actorUserId: 'super_admin',
    });

    await service.assignSeat({ orgId: 'org_empresa_a', moduleId: 'ultron', userId: 'u1', assignedBy: 'owner_a' });
    await service.assignSeat({ orgId: 'org_empresa_a', moduleId: 'ultron', userId: 'u2', assignedBy: 'owner_a' });

    // 3º usuário bloqueado pelo limite de 2 assentos
    await expect(
      service.assignSeat({ orgId: 'org_empresa_a', moduleId: 'ultron', userId: 'u3', assignedBy: 'owner_a' })
    ).rejects.toMatchObject({ code: 'seat_limit_reached', statusCode: 403 });

    // Revoga u1 -> libera 1 assento -> u3 consegue entrar
    await service.revokeSeat({ orgId: 'org_empresa_a', moduleId: 'ultron', userId: 'u1', actorUserId: 'owner_a' });
    const assignedU3 = await service.assignSeat({
      orgId: 'org_empresa_a',
      moduleId: 'ultron',
      userId: 'u3',
      assignedBy: 'owner_a',
    });
    expect(assignedU3.userId).toBe('u3');
  });

  it('controla ciclo de solicitação de acesso com execução automática de seat_upgrade e sync de role no IdP', async () => {
    const grantedRoles: string[] = [];
    const revokedRoles: string[] = [];
    const seatRepo = new InMemorySeatRepo();
    const audit = new MemoryAudit();
    const seatService = new SeatService(seatRepo, audit, {
      createOrganization: async () => ({ orgId: 'org_empresa_a' }),
      syncProjectGrant: async () => {},
      grantUserModuleRole: async ({ userId, moduleId }) => {
        grantedRoles.push(`${userId}:module:${moduleId}`);
      },
      revokeUserModuleRole: async ({ userId, moduleId }) => {
        revokedRoles.push(`${userId}:module:${moduleId}`);
      },
    });
    const reqRepo = new InMemoryRequestRepo();
    const service = new AccessRequestService(reqRepo, audit, { seatService });

    const req = await service.submit({
      orgId: 'org_empresa_a',
      requestedBy: 'owner_a',
      requestType: 'seat_upgrade',
      payload: { module_id: 'ultron', requested_max_seats: 15 },
      justification: 'Novo time de engenharia entrando no Hub',
    });
    expect(req.status).toBe('pending');

    const approved = await service.review({
      requestId: req.id,
      decision: 'approved',
      reviewedBy: 'super_admin',
      reviewNote: 'Contrato atualizado para 15 assentos',
    });
    expect(approved.status).toBe('approved');

    // Auto-execução deve ter atualizado a cota do Ultron para 15 assentos automaticamente!
    const seats = await seatService.getSummary('org_empresa_a');
    expect(seats.find((s) => s.moduleId === 'ultron')?.maxSeats).toBe(15);

    // Atribuir e revogar assento deve sincronizar a role module:ultron no IdP
    await seatService.assignSeat({
      orgId: 'org_empresa_a',
      moduleId: 'ultron',
      userId: 'u_sync',
      assignedBy: 'owner_a',
    });
    expect(grantedRoles).toEqual(['u_sync:module:ultron']);

    await seatService.revokeSeat({
      orgId: 'org_empresa_a',
      moduleId: 'ultron',
      userId: 'u_sync',
      actorUserId: 'owner_a',
    });
    expect(revokedRoles).toEqual(['u_sync:module:ultron']);

    await expect(
      service.review({ requestId: req.id, decision: 'rejected', reviewedBy: 'super_admin' })
    ).rejects.toBeInstanceOf(ConflictError);
  });
});
