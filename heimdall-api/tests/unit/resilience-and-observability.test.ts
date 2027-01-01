import { describe, expect, it } from 'vitest';
import { buildServer } from '../../src/http/server.js';
import { InMemoryLruCacheAdapter } from '../../src/shared/adapters/in-memory-cache.adapter.js';
import { MetricsRegistry } from '../../src/shared/observability.js';
import type { CachePort } from '../../src/shared/ports/cache.port.js';
import { CircuitBreaker, ResilientCacheAdapter } from '../../src/shared/resilience.js';

describe('Resilience & Observability', () => {
  it('CircuitBreaker abre após falhas consecutivas e bloqueia chamadas com 503 circuit_open', async () => {
    const cb = new CircuitBreaker({
      name: 'zitadel-test',
      failureThreshold: 2,
      resetTimeoutMs: 60_000,
      maxRetries: 0,
    });

    await expect(cb.execute(async () => { throw new Error('boom 1'); })).rejects.toThrow('boom 1');
    expect(cb.getState()).toBe('closed');

    await expect(cb.execute(async () => { throw new Error('boom 2'); })).rejects.toThrow('boom 2');
    expect(cb.getState()).toBe('open');
    expect(cb.getStateNumeric()).toBe(1);

    await expect(cb.execute(async () => 'ok')).rejects.toMatchObject({
      code: 'circuit_open',
      statusCode: 503,
    });
  });

  it('ResilientCacheAdapter faz fail-open transparente quando o cache primário (Redis) falha', async () => {
    const brokenRedis: CachePort = {
      get: async () => { throw new Error('ECONNREFUSED'); },
      set: async () => { throw new Error('ECONNREFUSED'); },
      del: async () => { throw new Error('ECONNREFUSED'); },
      delByPrefix: async () => { throw new Error('ECONNREFUSED'); },
    };
    const fallback = new InMemoryLruCacheAdapter();
    const cache = new ResilientCacheAdapter(brokenRedis, fallback);

    await cache.set('authz:org1:u1', { allowed: true }, 30);
    expect(await cache.get<{ allowed: boolean }>('authz:org1:u1')).toEqual({ allowed: true });

    await cache.delByPrefix('authz:org1:');
    expect(await cache.get('authz:org1:u1')).toBeNull();
  });

  it('expõe /v1/metrics (Prometheus) com métricas HTTP e de domínio (AuthZ, PAT, Seats), x-request-id, /v1/ready e 429', async () => {
    const metrics = new MetricsRegistry();
    metrics.registerCircuitBreaker('zitadel', () => 0);
    metrics.recordAuthzCache('hit');
    metrics.recordAuthzDecision('minerva', 'allow');
    metrics.recordPatIntrospection('active');
    metrics.recordSeatLimitBlock('ultron');

    let dbHealthy = true;
    const app = await buildServer({
      authzService: {} as never,
      patService: {} as never,
      workspaceService: {} as never,
      verifyToken: async () => ({
        authType: 'jwt',
        userId: 'u1',
        orgId: 'org1',
        roles: [],
        rawToken: 't',
      }),
      checkDb: async () => dbHealthy,
      checkCache: async () => true,
      metrics,
      logLevel: 'silent',
      rateLimit: { enabled: true, max: 3, timeWindow: 60_000 },
    });

    const healthRes = await app.inject({
      method: 'GET',
      url: '/v1/health',
      headers: { 'x-request-id': 'trace-heimdall-123' },
    });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.headers['x-request-id']).toBe('trace-heimdall-123');

    dbHealthy = false;
    const readyDown = await app.inject({ method: 'GET', url: '/v1/ready' });
    expect(readyDown.statusCode).toBe(503);

    const metricsRes = await app.inject({ method: 'GET', url: '/v1/metrics' });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.body).toContain('heimdall_http_requests_total');
    expect(metricsRes.body).toContain('heimdall_http_request_duration_ms_bucket');
    expect(metricsRes.body).toContain('heimdall_circuit_breaker_state{service="zitadel"} 0');
    expect(metricsRes.body).toContain('heimdall_authz_decisions_total{module="minerva",decision="allow"} 1');
    expect(metricsRes.body).toContain('heimdall_authz_cache_total{result="hit"} 1');
    expect(metricsRes.body).toContain('heimdall_pat_introspections_total{result="active"} 1');
    expect(metricsRes.body).toContain('heimdall_seat_limit_blocks_total{module="ultron"} 1');

    // 4ª chamada dentro da janela de 3 req/min deve tomar 429 rate_limit_exceeded
    const limited = await app.inject({ method: 'GET', url: '/v1/health' });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('rate_limit_exceeded');

    await app.close();
  });
});
