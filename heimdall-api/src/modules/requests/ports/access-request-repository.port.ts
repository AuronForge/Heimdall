export type AccessRequestType =
  | 'new_user'
  | 'module_access'
  | 'seat_upgrade'
  | 'resource_permission';

export type AccessRequestStatus = 'pending' | 'approved' | 'rejected';

export interface AccessRequestRecord {
  id: string;
  orgId: string;
  requestedBy: string;
  requestType: AccessRequestType;
  payload: Record<string, unknown>;
  justification: string | null;
  status: AccessRequestStatus;
  reviewedBy: string | null;
  reviewNote: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
}

export interface CreateAccessRequestInput {
  orgId: string;
  requestedBy: string;
  requestType: AccessRequestType;
  payload: Record<string, unknown>;
  justification?: string | null;
}

export interface AccessRequestRepositoryPort {
  create(input: CreateAccessRequestInput): Promise<AccessRequestRecord>;
  findById(requestId: string): Promise<AccessRequestRecord | null>;
  list(filter: { orgId?: string; status?: AccessRequestStatus }): Promise<AccessRequestRecord[]>;
  updateDecision(input: {
    requestId: string;
    status: 'approved' | 'rejected';
    reviewedBy: string;
    reviewNote?: string | null;
  }): Promise<AccessRequestRecord | null>;
}
