import { HeimdallError, NotFoundError } from '../../../shared/errors.js';
import type { MetricsRegistry } from '../../../shared/observability.js';
import type { AuditLogPort } from '../../audit/ports/audit-log.port.js';
import type { IdentityProviderPort } from '../../workspaces/ports/identity-provider.port.js';
import type {
  SeatAssignmentRecord,
  SeatQuotaSummary,
  SeatRepositoryPort,
} from '../ports/seat-repository.port.js';

export class SeatService {
  constructor(
    private readonly repo: SeatRepositoryPort,
    private readonly audit: AuditLogPort,
    private readonly idp?: IdentityProviderPort,
    private readonly metrics?: MetricsRegistry
  ) {}

  async setModuleQuota(input: {
    orgId: string;
    moduleId: string;
    enabled: boolean;
    maxSeats: number;
    actorUserId: string;
  }): Promise<SeatQuotaSummary> {
    const summary = await this.repo.setModuleQuota({
      orgId: input.orgId,
      moduleId: input.moduleId,
      enabled: input.enabled,
      maxSeats: input.maxSeats,
    });

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      eventType: 'seats.quota.updated',
      targetType: 'workspace_module',
      targetId: input.moduleId,
      metadata: { enabled: input.enabled, maxSeats: input.maxSeats },
    });

    return summary;
  }

  async getSummary(orgId: string): Promise<SeatQuotaSummary[]> {
    return this.repo.getSummaryByOrg(orgId);
  }

  async assignSeat(input: {
    orgId: string;
    moduleId: string;
    userId: string;
    assignedBy: string;
  }): Promise<SeatAssignmentRecord> {
    let assignment: SeatAssignmentRecord;
    try {
      assignment = await this.repo.assignSeat(input);
    } catch (err) {
      if (err instanceof HeimdallError && err.code === 'seat_limit_reached') {
        this.metrics?.recordSeatLimitBlock(input.moduleId);
      }
      throw err;
    }

    let idpSynced = false;
    if (this.idp?.grantUserModuleRole) {
      await this.idp.grantUserModuleRole({
        orgId: input.orgId,
        userId: input.userId,
        moduleId: input.moduleId,
      });
      idpSynced = true;
    }

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.assignedBy,
      eventType: 'seats.assigned',
      targetType: `module:${input.moduleId}`,
      targetId: input.userId,
      metadata: { assignmentId: assignment.id, idpSynced },
    });

    return assignment;
  }

  async revokeSeat(input: {
    orgId: string;
    moduleId: string;
    userId: string;
    actorUserId: string;
  }): Promise<void> {
    const removed = await this.repo.revokeSeat({
      orgId: input.orgId,
      moduleId: input.moduleId,
      userId: input.userId,
    });

    if (!removed) {
      throw new NotFoundError(
        `Seat assignment for user ${input.userId} in ${input.moduleId} not found`
      );
    }

    let idpSynced = false;
    if (this.idp?.revokeUserModuleRole) {
      await this.idp.revokeUserModuleRole({
        orgId: input.orgId,
        userId: input.userId,
        moduleId: input.moduleId,
      });
      idpSynced = true;
    }

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.actorUserId,
      eventType: 'seats.revoked',
      targetType: `module:${input.moduleId}`,
      targetId: input.userId,
      metadata: { assignmentId: removed.id, idpSynced },
    });
  }
}
