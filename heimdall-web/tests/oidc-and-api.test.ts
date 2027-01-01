import { describe, expect, it } from 'vitest';
import { HeimdallApiClient } from '../src/lib/api.ts';
import { buildAuthorizeUrl, generatePkcePair } from '../src/lib/oidc.ts';

describe('Heimdall Web — OIDC PKCE & API Client', () => {
  it('gera par PKCE S256 e monta URL OIDC escopada por org_id', async () => {
    const { verifier, challenge } = await generatePkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(40);
    expect(challenge.length).toBeGreaterThanOrEqual(40);

    const url = buildAuthorizeUrl(
      {
        issuerUrl: 'http://localhost:8080',
        clientId: 'heimdall-web-client',
        redirectUri: 'http://localhost:4306/callback',
      },
      {
        codeChallenge: challenge,
        state: 'state-123',
        orgId: 'org_empresa_a',
      }
    );

    const parsed = new URL(url);
    expect(parsed.pathname).toBe('/oauth/v2/authorize');
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
    expect(parsed.searchParams.get('scope')).toContain('urn:zitadel:iam:org:id:org_empresa_a');
  });

  it('envia Bearer token ao consultar /v1/authz/check na heimdall-api', async () => {
    let capturedAuth = '';
    const mockFetch: typeof fetch = async (_input, init) => {
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return new Response(
        JSON.stringify({ allowed: true, decision: 'allow', matched_grant_id: 'g-1' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const client = new HeimdallApiClient('http://localhost:8080', () => 'jwt-abc', mockFetch);
    const res = await client.checkAuthz({
      org_id: 'org_empresa_a',
      user_id: 'user_1',
      module_id: 'minerva',
      resource_type: 'project',
      resource_id: 'proj_x',
      action: 'publish',
    });

    expect(capturedAuth).toBe('Bearer jwt-abc');
    expect(res.allowed).toBe(true);
  });
});
