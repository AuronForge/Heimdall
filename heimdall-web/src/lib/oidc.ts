export interface OidcConfig {
  issuerUrl: string;
  clientId: string;
  redirectUri: string;
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function generatePkcePair(): Promise<PkcePair> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const verifier = base64UrlEncode(random);

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));

  return { verifier, challenge };
}

export function buildAuthorizeUrl(
  config: OidcConfig,
  params: {
    codeChallenge: string;
    state: string;
    orgId?: string;
  }
): string {
  const issuer = config.issuerUrl.replace(/\/+$/, '');
  const scopes = [
    'openid',
    'profile',
    'email',
    'offline_access',
    'urn:zitadel:iam:org:project:id:zitadel:aud',
  ];

  if (params.orgId) {
    scopes.push(`urn:zitadel:iam:org:id:${params.orgId}`);
  }

  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    state: params.state,
  });

  return `${issuer}/oauth/v2/authorize?${query.toString()}`;
}

export async function exchangeAuthorizationCode(
  config: OidcConfig,
  input: { code: string; codeVerifier: string },
  fetchFn: typeof fetch = fetch
): Promise<{ access_token: string; id_token?: string; refresh_token?: string; expires_in?: number }> {
  const issuer = config.issuerUrl.replace(/\/+$/, '');
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    code: input.code,
    code_verifier: input.codeVerifier,
  });

  const res = await fetchFn(`${issuer}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!res.ok) {
    throw new Error(`OIDC token exchange failed (${res.status})`);
  }

  return res.json();
}
