import {
  createLocalJWKSet,
  createRemoteJWKSet,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from 'jose';
import {
  HeimdallForbiddenError,
  HeimdallSdkError,
  HeimdallUnauthorizedError,
} from './errors.js';
import type {
  AuthContext,
  HeimdallClientOptions,
  ProtectedResourceMetadata,
  ResourceCheckInput,
  TokenExchangeOptions,
} from './types.js';

interface CachedItem<T> {
  value: T;
  expiresAt: number;
}

const PAT_PREFIX = 'hmd_';

export class HeimdallClient {
  private readonly issuerUrl: string;
  private readonly heimdallApiUrl: string;
  public readonly moduleId: string;
  private readonly resourceUrl: string;
  private readonly clientId?: string;
  private readonly clientSecret?: string;
  private readonly serviceTokenProvider?: () => Promise<string>;
  private readonly fetchFn: typeof fetch;
  private readonly patCacheTtlMs: number;

  private jwksGetter: JWTVerifyGetKey;
  private readonly patCache = new Map<string, CachedItem<AuthContext>>();
  private m2mTokenCache: CachedItem<string> | null = null;

  constructor(options: HeimdallClientOptions) {
    this.issuerUrl = options.issuerUrl.replace(/\/+$/, '');
    this.heimdallApiUrl = (options.heimdallApiUrl ?? options.issuerUrl).replace(/\/+$/, '');
    this.moduleId = options.moduleId;
    this.resourceUrl =
      options.resourceUrl ?? `https://${options.moduleId}.auronforge.ai/mcp`;
    this.clientId = options.clientId;
    this.clientSecret = options.clientSecret;
    this.serviceTokenProvider = options.serviceTokenProvider;
    this.fetchFn = options.fetchFn ?? fetch;
    this.patCacheTtlMs = (options.patCacheTtlSeconds ?? 10) * 1000;

    const jwksEndpoint = options.jwksUrl ?? `${this.issuerUrl}/oauth/v2/keys`;
    this.jwksGetter = createRemoteJWKSet(new URL(jwksEndpoint));
  }

  /** Allows injecting a local JWKS (useful for offline unit tests) */
  public setLocalJwks(jwks: JSONWebKeySet): void {
    this.jwksGetter = createLocalJWKSet(jwks);
  }

  /** Extracts Bearer token from Authorization header */
  public extractBearerToken(authorizationHeader?: string): string {
    if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
      throw new HeimdallUnauthorizedError('Missing Bearer authorization header');
    }
    const token = authorizationHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new HeimdallUnauthorizedError('Empty Bearer token');
    }
    return token;
  }

  /** Unified verification for JWT (OIDC/OAuth 2.1/Token Exchange) and Scoped PAT (hmd_*) */
  public async verifyBearer(token: string): Promise<AuthContext> {
    if (token.startsWith(PAT_PREFIX)) {
      return this.verifyPat(token);
    }
    return this.verifyJwt(token);
  }

  private async verifyJwt(token: string): Promise<AuthContext> {
    try {
      const { payload } = await jwtVerify(token, this.jwksGetter, {
        issuer: this.issuerUrl,
      });

      const sub = typeof payload.sub === 'string' ? payload.sub : null;
      if (!sub) {
        throw new HeimdallUnauthorizedError('JWT missing sub claim');
      }

      const orgId =
        (payload['urn:zitadel:iam:org:id'] as string | undefined) ??
        (payload['org_id'] as string | undefined) ??
        '';

      const projectRolesClaim = payload['urn:zitadel:iam:org:project:roles'] as
        | Record<string, unknown>
        | undefined;
      const roles = projectRolesClaim ? Object.keys(projectRolesClaim) : [];
      const modules = roles
        .filter((r) => r.startsWith('module:'))
        .map((r) => r.slice('module:'.length));

      const scopeRaw = typeof payload.scope === 'string' ? payload.scope : '';
      const scopes = scopeRaw ? scopeRaw.split(/\s+/).filter(Boolean) : [];

      const actClaim = payload.act as { sub?: string } | undefined;
      const actorModule = typeof actClaim?.sub === 'string' ? actClaim.sub : undefined;

      const isM2m = Boolean(payload.client_id && !payload.email && !actorModule);

      return {
        authType: isM2m ? 'm2m' : 'jwt',
        userId: sub,
        orgId,
        modules,
        roles,
        scopes,
        actorModule,
        rawToken: token,
      };
    } catch (err) {
      if (err instanceof HeimdallSdkError) throw err;
      throw new HeimdallUnauthorizedError('Invalid or expired JWT token');
    }
  }

  private async verifyPat(token: string): Promise<AuthContext> {
    const cached = this.patCache.get(token);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const serviceBearer = await this.resolveServiceBearer();
    const res = await this.fetchFn(`${this.heimdallApiUrl}/v1/pats/introspect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${serviceBearer}`,
      },
      body: JSON.stringify({
        token,
        target_module: this.moduleId,
      }),
    });

    if (!res.ok) {
      throw new HeimdallUnauthorizedError(`PAT introspection failed (${res.status})`);
    }

    const data = (await res.json()) as {
      active: boolean;
      reason?: string;
      pat_id?: string;
      user_id?: string;
      org_id?: string;
      modules?: string[];
      roles?: string[];
      scopes?: string[];
      resource_filter?: Record<string, string[]> | null;
    };

    if (!data.active) {
      if (data.reason === 'module_not_allowed') {
        throw new HeimdallForbiddenError(
          `PAT does not grant access to module "${this.moduleId}"`,
          'module_not_entitled'
        );
      }
      throw new HeimdallUnauthorizedError(`PAT inactive: ${data.reason ?? 'unknown'}`);
    }

    const ctx: AuthContext = {
      authType: 'pat',
      userId: data.user_id!,
      orgId: data.org_id!,
      modules: data.modules ?? [],
      roles: data.roles ?? [],
      scopes: data.scopes ?? [],
      patId: data.pat_id,
      resourceFilter: data.resource_filter ?? undefined,
      rawToken: token,
    };

    if (this.patCacheTtlMs > 0) {
      this.patCache.set(token, {
        value: ctx,
        expiresAt: Date.now() + this.patCacheTtlMs,
      });
    }

    return ctx;
  }

  /** Layer 1 check: verifies workspace has entitlement for the module */
  public assertModule(ctx: AuthContext, moduleId: string = this.moduleId): void {
    if (!ctx.modules.includes(moduleId)) {
      throw new HeimdallForbiddenError(
        `Workspace "${ctx.orgId}" is not entitled to module "${moduleId}"`,
        'module_not_entitled'
      );
    }
  }

  /** Layer 2 check: verifies fine-grained resource permission (e.g. project publish) */
  public async can(ctx: AuthContext, input: ResourceCheckInput): Promise<boolean> {
    const targetModule = input.moduleId ?? this.moduleId;

    // Enforce PAT resource_filter locally first if present
    if (ctx.resourceFilter) {
      const filterKey = `${targetModule}:${input.resourceType}`;
      const allowedIds = ctx.resourceFilter[filterKey];
      if (allowedIds && !allowedIds.includes('*') && !allowedIds.includes(input.resourceId)) {
        return false;
      }
    }

    const serviceBearer = await this.resolveServiceBearer();
    const res = await this.fetchFn(`${this.heimdallApiUrl}/v1/authz/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${serviceBearer}`,
      },
      body: JSON.stringify({
        org_id: ctx.orgId,
        user_id: ctx.userId,
        module_id: targetModule,
        resource_type: input.resourceType,
        resource_id: input.resourceId,
        action: input.action,
      }),
    });

    if (!res.ok) {
      throw new HeimdallSdkError('authz_check_failed', `AuthZ check failed (${res.status})`, 502);
    }

    const data = (await res.json()) as { allowed: boolean };
    return Boolean(data.allowed);
  }

  /** Layer 2 assertion: throws HeimdallForbiddenError (403) if not allowed */
  public async assertCan(ctx: AuthContext, input: ResourceCheckInput): Promise<void> {
    const allowed = await this.can(ctx, input);
    if (!allowed) {
      throw new HeimdallForbiddenError(
        `Action "${input.action}" denied on ${input.resourceType}:${input.resourceId}`,
        'resource_forbidden'
      );
    }
  }

  /** Obtains a cached M2M access token via OAuth 2.0 Client Credentials */
  public async getM2mToken(scopes?: string[]): Promise<string> {
    if (!scopes && this.m2mTokenCache && this.m2mTokenCache.expiresAt > Date.now() + 15_000) {
      return this.m2mTokenCache.value;
    }

    if (!this.clientId || !this.clientSecret) {
      throw new HeimdallSdkError(
        'm2m_not_configured',
        'clientId and clientSecret are required for M2M token acquisition',
        500
      );
    }

    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    if (scopes && scopes.length > 0) {
      form.set('scope', scopes.join(' '));
    }

    const res = await this.fetchFn(`${this.issuerUrl}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });

    if (!res.ok) {
      throw new HeimdallSdkError('m2m_token_failed', `M2M token request failed (${res.status})`, 502);
    }

    const data = (await res.json()) as { access_token: string; expires_in?: number };
    if (!scopes) {
      this.m2mTokenCache = {
        value: data.access_token,
        expiresAt: Date.now() + (data.expires_in ?? 300) * 1000,
      };
    }
    return data.access_token;
  }

  /** RFC 8693 Token Exchange for bidirectional module-to-module delegation */
  public async exchangeToken(
    subjectToken: string,
    options: TokenExchangeOptions
  ): Promise<string> {
    if (!this.clientId || !this.clientSecret) {
      throw new HeimdallSdkError(
        'token_exchange_not_configured',
        'clientId and clientSecret are required for RFC 8693 Token Exchange',
        500
      );
    }

    const form = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: subjectToken,
      subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      audience: options.targetAudience ?? options.targetModule,
    });

    if (options.scopes && options.scopes.length > 0) {
      form.set('scope', options.scopes.join(' '));
    }

    const res = await this.fetchFn(`${this.issuerUrl}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });

    if (!res.ok) {
      throw new HeimdallSdkError(
        'token_exchange_failed',
        `RFC 8693 Token Exchange for "${options.targetModule}" failed (${res.status})`,
        502
      );
    }

    const data = (await res.json()) as { access_token: string };
    return data.access_token;
  }

  /** RFC 9728 Protected Resource Metadata (MCP OAuth 2.1 discovery) */
  public protectedResourceMetadata(): ProtectedResourceMetadata {
    return {
      resource: this.resourceUrl,
      authorization_servers: [this.issuerUrl],
      bearer_methods_supported: ['header'],
      scopes_supported: [
        'openid',
        'profile',
        'email',
        'urn:zitadel:iam:org:project:id:zitadel:aud',
      ],
    };
  }

  /** MCP-compliant WWW-Authenticate header for 401 responses */
  public wwwAuthenticateHeader(): string {
    const metadataUrl = new URL('/.well-known/oauth-protected-resource', this.resourceUrl).toString();
    return `Bearer resource_metadata="${metadataUrl}"`;
  }

  private async resolveServiceBearer(): Promise<string> {
    if (this.serviceTokenProvider) {
      return this.serviceTokenProvider();
    }
    return this.getM2mToken();
  }
}
