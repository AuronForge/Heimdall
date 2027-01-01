import type { FastifyInstance } from 'fastify';
import type { MetricsRegistry } from '../../shared/observability.js';

export interface HealthRouteOptions {
  checkDb?: () => Promise<boolean>;
  checkCache?: () => Promise<boolean>;
  metrics?: MetricsRegistry;
}

export function registerHealthRoutes(app: FastifyInstance, options: HealthRouteOptions = {}) {
  app.get(
    '/v1/health',
    {
      schema: {
        tags: ['Health'],
        summary: 'Liveness & status dos subsistemas da Heimdall API',
      },
    },
    async () => {
      const dbOk = options.checkDb ? await options.checkDb() : true;
      const cacheOk = options.checkCache ? await options.checkCache() : true;
      return {
        status: dbOk ? (cacheOk ? 'ok' : 'degraded_cache_fallback') : 'degraded',
        service: 'heimdall-api',
        version: '0.1.0',
        database: dbOk ? 'connected' : 'disconnected',
        cache: cacheOk ? 'connected' : 'fallback_in_memory',
        timestamp: new Date().toISOString(),
      };
    }
  );

  app.get(
    '/v1/ready',
    {
      schema: {
        tags: ['Health'],
        summary: 'Readiness probe (retorna 503 se PostgreSQL estiver indisponível)',
      },
    },
    async (_request, reply) => {
      const dbOk = options.checkDb ? await options.checkDb() : true;
      if (!dbOk) {
        return reply.status(503).send({ ready: false, database: 'disconnected' });
      }
      return { ready: true, database: 'connected' };
    }
  );

  if (options.metrics) {
    const metrics = options.metrics;
    app.get(
      '/v1/metrics',
      {
        schema: {
          tags: ['Observability'],
          summary: 'Métricas no formato Prometheus (latência, status HTTP e circuit breakers)',
        },
      },
      async (_request, reply) => {
        return reply
          .header('content-type', 'text/plain; version=0.0.4; charset=utf-8')
          .send(metrics.renderPrometheus());
      }
    );
  }
}
