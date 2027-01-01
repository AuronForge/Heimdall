export type AuthType = 'jwt' | 'pat' | 'm2m';

export interface AuthContext {
  authType: AuthType;
  userId: string;
  orgId: string;
  modules: string[];
  roles: string[];
  scopes: string[];
  actorModule?: string;
  patId?: string;
  resourceFilter?: Record<string, string[]>;
  rawToken: string;
}

export interface HeimdallClientOptions {
  /** Zitadel OIDC Issuer URL (ex: http://localhost:8080 or https://auth.auronforge.ai) */
  issuerUrl: string;
  /** Heimdall Control & AuthZ API base URL (ex: http://localhost:8080) */
  heimdallApiUrl?: string;
  /** Current module ID (ex: "ultron", "minerva", "jarvis", "pandora", "alexandria") */
  moduleId: string;
  /** Public MCP Protected Resource URL for RFC 9728 metadata */
  resourceUrl?: string;
  /** M2M Client ID for service-to-service & RFC 8693 Token Exchange */
  clientId?: string;
  /** M2M Client Secret (or custom static bearer for dev/testing) */
  clientSecret?: string;
  /** Optional custom bearer token provider for calling heimdall-api */
  serviceTokenProvider?: () => Promise<string>;
  /** Optional custom fetch implementation (useful for testing) */
  fetchFn?: typeof fetch;
  /** Optional custom JWKS getter (useful for testing with local keys) */
  jwksUrl?: string;
  /** In-memory cache TTL in seconds for PAT introspection (default: 10) */
  patCacheTtlSeconds?: number;
}

export interface ResourceCheckInput {
  resourceType: string;
  resourceId: string;
  action: string;
  moduleId?: string;
}

export interface TokenExchangeOptions {
  targetModule: string;
  targetAudience?: string;
  scopes?: string[];
}

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported: string[];
  scopes_supported: string[];
}
