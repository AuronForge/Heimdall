import { ConflictError, NotFoundError } from '../../../shared/errors.js';
import type { AuditLogPort } from '../../audit/ports/audit-log.port.js';
import type { AuthzService } from '../../authz/application/authz.service.js';
import type { SeatService } from '../../seats/application/seat.service.js';
import type {
  AccessRequestRecord,
  AccessRequestRepositoryPort,
  AccessRequestStatus,
  CreateAccessRequestInput,
} from '../ports/access-request-repository.port.js';

export interface AccessRequestExecutors {
  seatService?: SeatService;
  authzService?: AuthzService;
}

export class AccessRequestService {
  constructor(
    private readonly repo: AccessRequestRepositoryPort,
    private readonly audit: AuditLogPort,
    private readonly executors?: AccessRequestExecutors
  ) {}

  async submit(input: CreateAccessRequestInput): Promise<AccessRequestRecord> {
    const record = await this.repo.create(input);

    await this.audit.record({
      orgId: input.orgId,
      actorUserId: input.requestedBy,
      eventType: 'access_request.submitted',
      targetType: input.requestType,
      targetId: record.id,
      metadata: { payload: input.payload, justification: input.justification ?? null },
    });

    return record;
  }

  async list(filter: { orgId?: string; status?: AccessRequestStatus }): Promise<AccessRequestRecord[]> {
    return this.repo.list(filter);
  }

  async review(input: {
    requestId: string;
    decision: 'approved' | 'rejected';
    reviewedBy: string;
    reviewNote?: string | null;
  }): Promise<AccessRequestRecord> {
    const existing = await this.repo.findById(input.requestId);
    if (!existing) {
      throw new NotFoundError(`Access request ${input.requestId} not found`);
    }
    if (existing.status !== 'pending') {
      throw new ConflictError(`Access request ${input.requestId} is already ${existing.status}`);
    }

    const updated = await this.repo.updateDecision({
      requestId: input.requestId,
      status: input.decision,
      reviewedBy: input.reviewedBy,
      reviewNote: input.reviewNote ?? null,
    });

    if (!updated) {
      throw new NotFoundError(`Access request ${input.requestId} not found`);
    }

    let autoExecuted = false;
    if (input.decision === 'approved' && this.executors) {
      autoExecuted = await this.executeApprovedRequest(updated, input.reviewedBy);
    }

    await this.audit.record({
      orgId: updated.orgId,
      actorUserId: input.reviewedBy,
      eventType: `access_request.${input.decision}`,
      targetType: updated.requestType,
      targetId: updated.id,
      metadata: { reviewNote: input.reviewNote ?? null, autoExecuted },
    });

    return updated;
  }

  private async executeApprovedRequest(
    req: AccessRequestRecord,
    reviewedBy: string
  ): Promise<boolean> {
    const p = req.payload ?? {};

    if (
      (req.requestType === 'seat_upgrade' || req.requestType === 'module_access') &&
      this.executors?.seatService
    ) {
      const moduleId = typeof p.module_id === 'string' ? p.module_id : typeof p.moduleId === 'string' ? p.moduleId : null;
      const requestedSeats = Number(p.requested_max_seats ?? p.requestedSeats ?? p.max_seats ?? 5);
      if (moduleId && Number.isFinite(requestedSeats) && requestedSeats >= 0) {
        await this.executors.seatService.setModuleQuota({
          orgId: req.orgId,
          moduleId,
          enabled: true,
          maxSeats: requestedSeats,
          actorUserId: reviewedBy,
        });
        return true;
      }
    }

    if (req.requestType === 'new_user' && this.executors?.seatService) {
      const userId = typeof p.user_id === 'string' ? p.user_id : typeof p.userId === 'string' ? p.userId : null;
      const moduleId = typeof p.module_id === 'string' ? p.module_id : typeof p.moduleId === 'string' ? p.moduleId : null;
      if (userId && moduleId) {
        await this.executors.seatService.assignSeat({
          orgId: req.orgId,
          moduleId,
          userId,
          assignedBy: reviewedBy,
        });
        return true;
      }
    }

    if (req.requestType === 'resource_permission' && this.executors?.authzService) {
      const userId = typeof p.user_id === 'string' ? p.user_id : typeof p.userId === 'string' ? p.userId : null;
      const moduleId = typeof p.module_id === 'string' ? p.module_id : typeof p.moduleId === 'string' ? p.moduleId : null;
      const resourceType = typeof p.resource_type === 'string' ? p.resource_type : typeof p.resourceType === 'string' ? p.resourceType : null;
      const resourceId = typeof p.resource_id === 'string' ? p.resource_id : typeof p.resourceId === 'string' ? p.resourceId : null;
      const action = typeof p.action === 'string' ? p.action : null;

      if (userId && moduleId && resourceType && resourceId && action) {
        await this.executors.authzService.grant({
          orgId: req.orgId,
          userId,
          moduleId,
          resourceType,
          resourceId,
          action,
          effect: 'allow',
          grantedBy: reviewedBy,
        });
        return true;
      }
    }

    return false;
  }
}
