import { createZitadelTokenVerifier } from './http/auth-context.js';
import { buildServer } from './http/server.js';
import { AccountService } from './modules/account/application/account.service.js';
import { PostgresAuditAdapter } from './modules/audit/adapters/postgres-audit.adapter.js';
import { PostgresPolicyAdapter } from './modules/authz/adapters/postgres-policy.adapter.js';
import { AuthzService } from './modules/authz/application/authz.service.js';
import { PostgresPatAdapter } from './modules/pats/adapters/postgres-pat.adapter.js';
import { PatService } from './modules/pats/application/pat.service.js';
import { PostgresAccessRequestAdapter } from './modules/requests/adapters/postgres-access-request.adapter.js';
import { AccessRequestService } from './modules/requests/application/access-request.service.js';
import { PostgresSeatAdapter } from './modules/seats/adapters/postgres-seat.adapter.js';
import { SeatService } from './modules/seats/application/seat.service.js';
import { PostgresWorkspaceAdapter } from './modules/workspaces/adapters/postgres-workspace.adapter.js';
import { ZitadelIdentityAdapter } from './modules/workspaces/adapters/zitadel-identity.adapter.js';
import { WorkspaceService } from './modules/workspaces/application/workspace.service.js';
import { InMemoryLruCacheAdapter } from './shared/adapters/in-memory-cache.adapter.js';
import { RedisCacheAdapter } from './shared/adapters/redis-cache.adapter.js';
import { loadConfig } from './shared/config.js';
import { createPgPool } from './shared/db/postgres.js';
import { MetricsRegistry } from './shared/observability.js';
import type { CachePort } from './shared/ports/cache.port.js';
import { ResilientCacheAdapter } from './shared/resilience.js';

async function bootstrap() {
  const config = loadConfig();
  const pool = createPgPool(config.DATABASE_URL);
  const memoryCache = new InMemoryLruCacheAdapter();
  const redisCache = config.REDIS_URL ? new RedisCacheAdapter(config.REDIS_URL) : null;
  const cache: CachePort = redisCache
    ? new ResilientCacheAdapter(redisCache, memoryCache)
    : memoryCache;
  const metrics = new MetricsRegistry();

  // Driven Adapters (Hexagonal Outbound)
  const auditAdapter = new PostgresAuditAdapter(pool);
  const policyAdapter = new PostgresPolicyAdapter(pool);
  const patAdapter = new PostgresPatAdapter(pool);
  const seatAdapter = new PostgresSeatAdapter(pool);
  const requestAdapter = new PostgresAccessRequestAdapter(pool);
  const workspaceRepo = new PostgresWorkspaceAdapter(pool);
  const identityAdapter = new ZitadelIdentityAdapter({
    apiUrl: config.ZITADEL_API_URL,
    managementPat: config.ZITADEL_MANAGEMENT_PAT,
    hubProjectId: config.ZITADEL_HUB_PROJECT_ID,
  });
  metrics.registerCircuitBreaker('zitadel', () => identityAdapter.circuitBreaker.getStateNumeric());

  // Application Services (Hexagonal Core)
  const authzService = new AuthzService(
    policyAdapter,
    cache,
    auditAdapter,
    config.AUTHZ_CACHE_TTL_SECONDS,
    metrics
  );
  const patService = new PatService(
    patAdapter,
    cache,
    auditAdapter,
    config.PAT_CACHE_TTL_SECONDS,
    metrics
  );
  const seatService = new SeatService(seatAdapter, auditAdapter, identityAdapter, metrics);
  const accessRequestService = new AccessRequestService(requestAdapter, auditAdapter, {
    seatService,
    authzService,
  });
  const workspaceService = new WorkspaceService(workspaceRepo, identityAdapter, auditAdapter);
  const accountService = new AccountService(identityAdapter, auditAdapter);

  // Driving Adapter (Fastify HTTP Server)
  const app = await buildServer({
    authzService,
    patService,
    workspaceService,
    seatService,
    accessRequestService,
    accountService,
    auditLog: auditAdapter,
    verifyToken: createZitadelTokenVerifier(config.ZITADEL_ISSUER_URL),
    checkDb: async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    checkCache: async () => (redisCache ? redisCache.ping() : true),
    metrics,
    logLevel: config.LOG_LEVEL,
    rateLimit: {
      enabled: true,
      max: config.RATE_LIMIT_MAX,
      timeWindow: config.RATE_LIMIT_WINDOW_MS,
    },
  });

  const shutdown = async () => {
    await app.close();
    if (redisCache) await redisCache.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.PORT, host: config.HOST });
}

bootstrap().catch((err) => {
  console.error('[HEIMDALL-API FATAL]', err);
  process.exit(1);
});
