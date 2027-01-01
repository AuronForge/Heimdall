declare module '*/heimdall-api/dist/http/server.js' {
  export interface FastifyServerLike {
    listen(opts: { port: number; host: string }): Promise<string>;
    close(): Promise<void>;
  }
  export function buildServer(deps: {
    authzService: unknown;
    patService: unknown;
    workspaceService: unknown;
    seatService?: unknown;
    accessRequestService?: unknown;
    auditLog?: unknown;
    verifyToken: (token: string) => Promise<{
      authType: 'jwt' | 'm2m';
      userId: string;
      orgId: string;
      roles: string[];
      rawToken: string;
    }>;
    checkDb?: () => Promise<boolean>;
    logLevel?: string;
  }): Promise<FastifyServerLike>;
}

declare module '*/heimdall-api/dist/modules/audit/adapters/postgres-audit.adapter.js' {
  export class PostgresAuditAdapter {
    constructor(pool: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/authz/adapters/postgres-policy.adapter.js' {
  export class PostgresPolicyAdapter {
    constructor(pool: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/authz/application/authz.service.js' {
  export class AuthzService {
    constructor(policy: unknown, cache: unknown, audit: unknown, cacheTtlSeconds?: number);
  }
}

declare module '*/heimdall-api/dist/modules/pats/adapters/postgres-pat.adapter.js' {
  export class PostgresPatAdapter {
    constructor(pool: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/pats/application/pat.service.js' {
  export class PatService {
    constructor(repo: unknown, cache: unknown, audit: unknown, cacheTtlSeconds?: number);
  }
}

declare module '*/heimdall-api/dist/modules/workspaces/adapters/postgres-workspace.adapter.js' {
  export class PostgresWorkspaceAdapter {
    constructor(pool: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/workspaces/application/workspace.service.js' {
  export class WorkspaceService {
    constructor(repo: unknown, idp: unknown, audit: unknown);
  }
}

declare module '*/heimdall-api/dist/shared/adapters/in-memory-cache.adapter.js' {
  export class InMemoryLruCacheAdapter {
    constructor();
  }
}

declare module '*/heimdall-api/dist/modules/seats/adapters/postgres-seat.adapter.js' {
  export class PostgresSeatAdapter {
    constructor(pool: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/seats/application/seat.service.js' {
  export class SeatService {
    constructor(repo: unknown, audit: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/requests/adapters/postgres-access-request.adapter.js' {
  export class PostgresAccessRequestAdapter {
    constructor(pool: unknown);
  }
}

declare module '*/heimdall-api/dist/modules/requests/application/access-request.service.js' {
  export class AccessRequestService {
    constructor(repo: unknown, audit: unknown, executors?: { seatService?: unknown; authzService?: unknown });
  }
}
