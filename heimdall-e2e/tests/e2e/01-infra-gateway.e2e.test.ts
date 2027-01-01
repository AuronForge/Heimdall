import { describe, expect, it } from 'vitest';
import { loadE2eEnv } from '../helpers/env.js';

const { gatewayUrl } = loadE2eEnv();

interface OidcDiscoveryDocument {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  [key: string]: unknown;
}

interface JwksDocument {
  keys: Array<{
    kty: string;
    kid?: string;
    use?: string;
    alg?: string;
    [key: string]: unknown;
  }>;
}

describe('01 — Infraestrutura e Gateway Heimdall (Caddy + Zitadel)', () => {
  it('GET /healthz deve responder 200 ok', async () => {
    const res = await fetch(`${gatewayUrl}/healthz`);
    const body = (await res.text()).trim();

    expect(res.status).toBe(200);
    expect(body.toLowerCase()).toContain('ok');
  });

  it('GET /.well-known/openid-configuration deve expor endpoints OIDC válidos', async () => {
    const res = await fetch(`${gatewayUrl}/.well-known/openid-configuration`);
    expect(res.status).toBe(200);

    const doc = (await res.json()) as OidcDiscoveryDocument;

    expect(doc.issuer).toBeTruthy();
    expect(doc.authorization_endpoint).toMatch(/^https?:\/\//);
    expect(doc.token_endpoint).toMatch(/^https?:\/\//);
    expect(doc.jwks_uri).toMatch(/^https?:\/\//);
  });

  it('GET /oauth/v2/keys deve retornar conjunto JWKS com chaves válidas', async () => {
    const res = await fetch(`${gatewayUrl}/oauth/v2/keys`);
    expect(res.status).toBe(200);

    const jwks = (await res.json()) as JwksDocument;

    expect(Array.isArray(jwks.keys)).toBe(true);
    expect(jwks.keys.length).toBeGreaterThan(0);
    for (const key of jwks.keys) {
      expect(typeof key.kty).toBe('string');
      expect(key.kty.length).toBeGreaterThan(0);
    }
  });
});
