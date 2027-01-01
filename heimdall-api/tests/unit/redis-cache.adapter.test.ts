import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RedisCacheAdapter } from '../../src/shared/adapters/redis-cache.adapter.js';

describe('RedisCacheAdapter (Redis 7 local)', () => {
  const prefix = `heimdall:test:${Date.now()}:`;
  let adapter: RedisCacheAdapter;

  beforeAll(() => {
    adapter = new RedisCacheAdapter(process.env.REDIS_URL || 'redis://localhost:6379', prefix);
  });

  afterAll(async () => {
    await adapter.delByPrefix('');
    await adapter.close();
  });

  it('grava, lê, remove por chave e invalida em lote por prefixo via SCAN', async () => {
    expect(await adapter.ping()).toBe(true);

    await adapter.set('authz:org1:u1:proj_x', { allowed: true }, 30);
    await adapter.set('authz:org1:u1:proj_y', { allowed: false }, 30);
    await adapter.set('authz:org1:u2:proj_x', { allowed: true }, 30);

    expect(await adapter.get<{ allowed: boolean }>('authz:org1:u1:proj_x')).toEqual({
      allowed: true,
    });

    await adapter.delByPrefix('authz:org1:u1:');

    expect(await adapter.get('authz:org1:u1:proj_x')).toBeNull();
    expect(await adapter.get('authz:org1:u1:proj_y')).toBeNull();
    expect(await adapter.get<{ allowed: boolean }>('authz:org1:u2:proj_x')).toEqual({
      allowed: true,
    });
  });
});
