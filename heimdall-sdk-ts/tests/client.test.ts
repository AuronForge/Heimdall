import Fastify from 'fastify';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { HeimdallClient } from '../src/client.js';
import { HeimdallForbiddenError } from '../src/errors.js';
import {
  createRequireModuleHook,
  registerMcpProtectedResourceRoute,
} from '../src/fastify.js';

describe('HeimdallClient (@auronforge/heimdall)', () => {
  it('valida JWT assinado localmente, extrai org_id/modules/act e aplica assertModule', async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk = await exportJWK(publicKey);
    jwk.kid = 'test-key-1';
    jwk.alg = 'RS256';
    jwk.use = 'sig';

    const client = new HeimdallClient({
      issuerUrl: 'https://auth.auronforge.ai',
      moduleId: 'minerva',
    });
    client.setLocalJwks({ keys: [jwk] });

    const jwt = await new SignJWT({
      'urn:zitadel:iam:org:id': 'org_empresa_a',
      'urn:zitadel:iam:org:project:roles': {
        'module:minerva': { org_empresa_a: 'Empresa A' },
        'minerva:operator': { org_empresa_a: 'Empresa A' },
      },
      act: { sub: 'sa-ultron' },
      scope: 'openid profile',
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
      .setIssuer('https://auth.auronforge.ai')
      .setSubject('user_42')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey);

    const ctx = await client.verifyBearer(jwt);
    expect(ctx.authType).toBe('jwt');
    expect(ctx.userId).toBe('user_42');
    expect(ctx.orgId).toBe('org_empresa_a');
    expect(ctx.modules).toEqual(['minerva']);
    expect(ctx.actorModule).toBe('sa-ultron');

    expect(() => client.assertModule(ctx, 'minerva')).not.toThrow();
    expect(() => client.assertModule(ctx, 'pandora')).toThrow(HeimdallForbiddenError);
  });

  it('valida Scoped PAT hmd_live_*, aplica resourceFilter local e consulta /v1/authz/check', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/v1/pats/introspect')) {
        return new Response(
          JSON.stringify({
            active: true,
            pat_id: 'pat-1',
            user_id: 'user_42',
            org_id: 'org_empresa_a',
            modules: ['minerva'],
            roles: ['module:minerva'],
            scopes: ['minerva:publish'],
            resource_filter: { 'minerva:project': ['proj_x'] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/v1/authz/check')) {
        return new Response(JSON.stringify({ allowed: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HeimdallClient({
      issuerUrl: 'https://auth.auronforge.ai',
      moduleId: 'minerva',
      serviceTokenProvider: async () => 'svc-token',
      fetchFn: mockFetch,
    });

    const ctx = await client.verifyBearer('hmd_live_12345678_secret');
    expect(ctx.authType).toBe('pat');
    expect(ctx.orgId).toBe('org_empresa_a');

    // Projeto permitido no PAT -> chama /v1/authz/check
    expect(
      await client.can(ctx, {
        resourceType: 'project',
        resourceId: 'proj_x',
        action: 'publish',
      })
    ).toBe(true);

    // Projeto bloqueado pelo resource_filter do PAT -> nega localmente sem chamada extra
    expect(
      await client.can(ctx, {
        resourceType: 'project',
        resourceId: 'proj_z',
        action: 'publish',
      })
    ).toBe(false);

    expect(calls.filter((c) => c.endsWith('/v1/authz/check'))).toHaveLength(1);
  });

  it('executa RFC 8693 Token Exchange e expõe metadata RFC 9728 no Fastify', async () => {
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/oauth/v2/token')) {
        const body = String(init?.body ?? '');
        expect(body).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange');
        expect(body).toContain('audience=minerva');
        return new Response(JSON.stringify({ access_token: 'delegated-jwt-minerva' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const client = new HeimdallClient({
      issuerUrl: 'https://auth.auronforge.ai',
      moduleId: 'ultron',
      resourceUrl: 'https://ultron.auronforge.ai/mcp',
      clientId: 'sa-ultron',
      clientSecret: 'secret',
      fetchFn: mockFetch,
    });

    const delegated = await client.exchangeToken('user-jwt', { targetModule: 'minerva' });
    expect(delegated).toBe('delegated-jwt-minerva');

    const app = Fastify();
    registerMcpProtectedResourceRoute(app, client);
    app.get('/protected', { preHandler: createRequireModuleHook(client) }, async () => ({ ok: true }));

    const metaRes = await app.inject({ method: 'GET', url: '/.well-known/oauth-protected-resource' });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.json().authorization_servers).toEqual(['https://auth.auronforge.ai']);

    const unauthRes = await app.inject({ method: 'GET', url: '/protected' });
    expect(unauthRes.statusCode).toBe(401);
    expect(unauthRes.headers['www-authenticate']).toContain(
      'https://ultron.auronforge.ai/.well-known/oauth-protected-resource'
    );
  });
});
