import { HeimdallError } from '../../../shared/errors.js';
import { CircuitBreaker } from '../../../shared/resilience.js';
import type {
  IdentityProviderPort,
  UpdateUserProfileInput,
  UserProfileRecord,
} from '../ports/identity-provider.port.js';

export interface ZitadelAdapterOptions {
  apiUrl: string;
  managementPat: string;
  hubProjectId: string;
  timeoutMs?: number;
}

const BASE_ORG_ROLES = ['org:owner', 'org:admin', 'org:member'];

export class ZitadelIdentityAdapter implements IdentityProviderPort {
  private readonly apiUrl: string;
  private readonly pat: string;
  private readonly projectId: string;
  public readonly circuitBreaker: CircuitBreaker;

  constructor(options: ZitadelAdapterOptions) {
    this.apiUrl = options.apiUrl.replace(/\/+$/, '');
    this.pat = options.managementPat;
    this.projectId = options.hubProjectId;
    this.circuitBreaker = new CircuitBreaker({
      name: 'zitadel',
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
      timeoutMs: options.timeoutMs ?? 5_000,
      maxRetries: 1,
    });
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.circuitBreaker.execute(async (signal) => {
      const res = await fetch(`${this.apiUrl}${path}`, {
        method,
        signal,
        headers: {
          Authorization: `Bearer ${this.pat}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

      const text = await res.text();
      const payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};

      if (!res.ok) {
        throw new HeimdallError(
          'idp_error',
          `Zitadel ${method} ${path} failed (${res.status}): ${String(payload.message ?? res.statusText)}`,
          res.status >= 500 ? 502 : res.status,
          payload
        );
      }

      return payload as T;
    });
  }

  async createOrganization(input: { name: string; slug: string }): Promise<{ orgId: string }> {
    const res = await this.request<{ organizationId?: string; id?: string }>(
      'POST',
      '/v2/organizations',
      { name: input.name }
    );
    const orgId = res.organizationId ?? res.id;
    if (!orgId) {
      throw new HeimdallError('idp_error', 'Zitadel did not return an organizationId', 502);
    }
    return { orgId };
  }

  async syncProjectGrant(input: { orgId: string; enabledModules: string[] }): Promise<void> {
    if (!this.projectId) {
      throw new HeimdallError('idp_misconfigured', 'ZITADEL_HUB_PROJECT_ID is not configured', 500);
    }

    const roleKeys = [
      ...BASE_ORG_ROLES,
      ...input.enabledModules.flatMap((m) => [
        `module:${m}`,
        `${m}:admin`,
        `${m}:operator`,
        `${m}:viewer`,
      ]),
    ];

    const search = await this.request<{ result?: Array<{ grantId: string; grantedOrgId: string }> }>(
      'POST',
      `/management/v1/projects/${this.projectId}/grants/_search`,
      { query: { limit: 200 } }
    );

    const existing = search.result?.find((g) => g.grantedOrgId === input.orgId);
    if (existing) {
      await this.request(
        'PUT',
        `/management/v1/projects/${this.projectId}/grants/${existing.grantId}`,
        { roleKeys }
      );
      return;
    }

    await this.request('POST', `/management/v1/projects/${this.projectId}/grants`, {
      grantedOrgId: input.orgId,
      roleKeys,
    });
  }

  private async requestInOrg<T>(
    orgId: string,
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    const res = await fetch(`${this.apiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.pat}`,
        Accept: 'application/json',
        'x-zitadel-orgid': orgId,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new HeimdallError(
        'idp_error',
        `Zitadel ${method} ${path} (org=${orgId}) failed (${res.status}): ${String(payload.message ?? res.statusText)}`,
        502,
        payload
      );
    }
    return payload as T;
  }

  async grantUserModuleRole(input: {
    orgId: string;
    userId: string;
    moduleId: string;
  }): Promise<void> {
    if (!this.projectId || !this.pat) return;
    const roleKey = `module:${input.moduleId}`;
    const search = await this.requestInOrg<{
      result?: Array<{ id: string; projectId: string; roleKeys?: string[] }>;
    }>(input.orgId, 'POST', '/management/v1/users/grants/_search', {
      queries: [
        { userIdQuery: { userId: input.userId } },
        { projectIdQuery: { projectId: this.projectId } },
      ],
    });

    const existing = search.result?.[0];
    if (existing) {
      const merged = Array.from(new Set([...(existing.roleKeys ?? []), roleKey]));
      await this.requestInOrg(
        input.orgId,
        'PUT',
        `/management/v1/users/${input.userId}/grants/${existing.id}`,
        { roleKeys: merged }
      );
      return;
    }

    await this.requestInOrg(input.orgId, 'POST', `/management/v1/users/${input.userId}/grants`, {
      projectId: this.projectId,
      roleKeys: [roleKey],
    });
  }

  async revokeUserModuleRole(input: {
    orgId: string;
    userId: string;
    moduleId: string;
  }): Promise<void> {
    if (!this.projectId || !this.pat) return;
    const roleKey = `module:${input.moduleId}`;
    const search = await this.requestInOrg<{
      result?: Array<{ id: string; projectId: string; roleKeys?: string[] }>;
    }>(input.orgId, 'POST', '/management/v1/users/grants/_search', {
      queries: [
        { userIdQuery: { userId: input.userId } },
        { projectIdQuery: { projectId: this.projectId } },
      ],
    });

    const existing = search.result?.[0];
    if (!existing) return;

    const remaining = (existing.roleKeys ?? []).filter((r) => r !== roleKey);
    await this.requestInOrg(
      input.orgId,
      'PUT',
      `/management/v1/users/${input.userId}/grants/${existing.id}`,
      { roleKeys: remaining }
    );
  }

  async getUserProfile(userId: string): Promise<UserProfileRecord> {
    const res = await this.request<{
      user?: {
        userId?: string;
        human?: {
          profile?: {
            givenName?: string;
            familyName?: string;
            displayName?: string;
            preferredLanguage?: string;
          };
          email?: { email?: string };
          phone?: { phone?: string };
        };
      };
    }>('GET', `/v2/users/${encodeURIComponent(userId)}`);

    const human = res.user?.human;
    const profile = human?.profile;
    return {
      userId: res.user?.userId ?? userId,
      firstName: profile?.givenName ?? '',
      lastName: profile?.familyName ?? '',
      displayName:
        profile?.displayName ??
        `${profile?.givenName ?? ''} ${profile?.familyName ?? ''}`.trim(),
      email: human?.email?.email ?? '',
      phone: human?.phone?.phone ?? null,
      preferredLanguage: profile?.preferredLanguage ?? 'pt-BR',
    };
  }

  async updateUserProfile(input: UpdateUserProfileInput): Promise<UserProfileRecord> {
    const displayName =
      input.displayName?.trim() || `${input.firstName.trim()} ${input.lastName.trim()}`.trim();

    await this.request('PUT', `/v2/users/human/${encodeURIComponent(input.userId)}`, {
      profile: {
        givenName: input.firstName.trim(),
        familyName: input.lastName.trim(),
        displayName,
        ...(input.preferredLanguage ? { preferredLanguage: input.preferredLanguage } : {}),
      },
      ...(input.email ? { email: { email: input.email.trim() } } : {}),
      ...(input.phone ? { phone: { phone: input.phone.trim() } } : {}),
    });

    return {
      userId: input.userId,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      displayName,
      email: input.email?.trim() ?? '',
      phone: input.phone ?? null,
      preferredLanguage: input.preferredLanguage ?? 'pt-BR',
    };
  }

  async changeUserPassword(input: {
    userId: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<void> {
    await this.request('POST', `/v2/users/${encodeURIComponent(input.userId)}/password`, {
      currentPassword: input.currentPassword,
      newPassword: {
        password: input.newPassword,
        changeRequired: false,
      },
    });
  }

  async requestPasswordReset(input: { userId: string }): Promise<void> {
    await this.request('POST', `/v2/users/${encodeURIComponent(input.userId)}/password_reset`, {
      sendLink: {
        notificationType: 'NOTIFICATION_TYPE_Email',
      },
    });
  }
}
