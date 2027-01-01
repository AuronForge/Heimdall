export interface WorkspaceItem {
  orgId: string;
  slug: string;
  name: string;
  type: 'personal' | 'enterprise';
  modules: string[];
}

export interface PatItem {
  id: string;
  orgId: string;
  name: string;
  tokenPrefix: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter: Record<string, string[]> | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreatedPatResponse extends PatItem {
  plainToken: string;
}

export interface ResourceGrantItem {
  id: string;
  orgId: string;
  userId: string;
  moduleId: string;
  resourceType: string;
  resourceId: string;
  action: string;
  effect: 'allow' | 'deny';
  grantedBy: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface SeatQuotaItem {
  orgId: string;
  moduleId: string;
  enabled: boolean;
  maxSeats: number;
  usedSeats: number;
  availableSeats: number;
  assignedUserIds: string[];
}

export interface AccessRequestItem {
  id: string;
  orgId: string;
  requestedBy: string;
  requestType: 'new_user' | 'module_access' | 'seat_upgrade' | 'resource_permission';
  payload: Record<string, unknown>;
  justification: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  orgId: string;
  actorUserId: string;
  actorModule: string | null;
  eventType: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface UserProfileItem {
  userId: string;
  firstName: string;
  lastName: string;
  displayName: string;
  email: string;
  phone?: string | null;
  preferredLanguage?: string;
}

export class HeimdallApiClient {
  private readonly baseUrl: string;
  private readonly getToken: () => string | null;
  private readonly fetchFn: typeof fetch;

  constructor(baseUrl: string, getToken: () => string | null, fetchFn: typeof fetch = fetch) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.getToken = getToken;
    this.fetchFn = fetchFn;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = this.getToken();
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (res.status === 204) {
      return undefined as T;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { detail?: string; message?: string }).detail || `API error (${res.status})`);
    }
    return data as T;
  }

  health() {
    return this.request<{ status: string; database: string; version: string }>('GET', '/v1/health');
  }

  listPats() {
    return this.request<{ pats: PatItem[] }>('GET', '/v1/pats');
  }

  createPat(input: {
    name: string;
    allowed_modules: string[];
    scopes: string[];
    resource_filter?: Record<string, string[]> | null;
    expires_in_days: number;
  }) {
    return this.request<CreatedPatResponse>('POST', '/v1/pats', input);
  }

  revokePat(patId: string) {
    return this.request<void>('DELETE', `/v1/pats/${patId}`);
  }

  listGrants(orgId: string) {
    return this.request<{ grants: ResourceGrantItem[] }>(
      'GET',
      `/v1/authz/grants?org_id=${encodeURIComponent(orgId)}`
    );
  }

  createGrant(input: {
    org_id: string;
    user_id: string;
    module_id: string;
    resource_type: string;
    resource_id: string;
    action: string;
    effect: 'allow' | 'deny';
  }) {
    return this.request<ResourceGrantItem>('POST', '/v1/authz/grants', input);
  }

  revokeGrant(orgId: string, grantId: string) {
    return this.request<void>(
      'DELETE',
      `/v1/authz/grants/${grantId}?org_id=${encodeURIComponent(orgId)}`
    );
  }

  checkAuthz(input: {
    org_id: string;
    user_id: string;
    module_id: string;
    resource_type: string;
    resource_id: string;
    action: string;
  }) {
    return this.request<{ allowed: boolean; decision: string; matched_grant_id: string | null }>(
      'POST',
      '/v1/authz/check',
      input
    );
  }

  syncWorkspaceModules(orgId: string, enabledModules: string[]) {
    return this.request<WorkspaceItem>('PUT', `/v1/workspaces/${orgId}/modules`, {
      enabled_modules: enabledModules,
    });
  }

  createEnterpriseWorkspace(input: { name: string; enabled_modules: string[] }) {
    return this.request<WorkspaceItem>('POST', '/v1/workspaces', input);
  }

  listSeats(orgId: string) {
    return this.request<{ seats: SeatQuotaItem[] }>(
      'GET',
      `/v1/workspaces/${encodeURIComponent(orgId)}/seats`
    );
  }

  setSeatQuota(orgId: string, moduleId: string, input: { enabled: boolean; max_seats: number }) {
    return this.request<SeatQuotaItem>(
      'PUT',
      `/v1/workspaces/${encodeURIComponent(orgId)}/modules/${encodeURIComponent(moduleId)}/quota`,
      input
    );
  }

  assignSeat(orgId: string, moduleId: string, userId: string) {
    return this.request<unknown>(
      'POST',
      `/v1/workspaces/${encodeURIComponent(orgId)}/modules/${encodeURIComponent(moduleId)}/seats`,
      { user_id: userId }
    );
  }

  revokeSeat(orgId: string, moduleId: string, userId: string) {
    return this.request<void>(
      'DELETE',
      `/v1/workspaces/${encodeURIComponent(orgId)}/modules/${encodeURIComponent(moduleId)}/seats/${encodeURIComponent(userId)}`
    );
  }

  listAccessRequests(orgId?: string) {
    const q = orgId ? `?org_id=${encodeURIComponent(orgId)}` : '';
    return this.request<{ requests: AccessRequestItem[] }>('GET', `/v1/access-requests${q}`);
  }

  submitAccessRequest(input: {
    org_id: string;
    request_type: AccessRequestItem['requestType'];
    payload: Record<string, unknown>;
    justification?: string | null;
  }) {
    return this.request<AccessRequestItem>('POST', '/v1/access-requests', input);
  }

  reviewAccessRequest(requestId: string, input: { decision: 'approved' | 'rejected'; review_note?: string }) {
    return this.request<AccessRequestItem>(
      'POST',
      `/v1/access-requests/${encodeURIComponent(requestId)}/review`,
      input
    );
  }

  listAuditLogs(filter: { orgId?: string; eventType?: string; limit?: number } = {}) {
    const params = new URLSearchParams();
    if (filter.orgId) params.set('org_id', filter.orgId);
    if (filter.eventType) params.set('event_type', filter.eventType);
    if (filter.limit) params.set('limit', String(filter.limit));
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.request<{ events: AuditLogItem[] }>('GET', `/v1/audit${q}`);
  }

  getMyProfile() {
    return this.request<UserProfileItem>('GET', '/v1/account/me');
  }

  updateMyProfile(input: {
    first_name: string;
    last_name: string;
    display_name?: string;
    email?: string;
    phone?: string | null;
    preferred_language?: string;
  }) {
    return this.request<UserProfileItem>('PUT', '/v1/account/me', input);
  }

  changeMyPassword(input: { current_password: string; new_password: string }) {
    return this.request<void>('POST', '/v1/account/me/password', input);
  }

  triggerPasswordReset(userId: string) {
    return this.request<{ status: string; userId: string }>(
      'POST',
      `/v1/account/users/${encodeURIComponent(userId)}/password-reset`,
      {}
    );
  }
}
