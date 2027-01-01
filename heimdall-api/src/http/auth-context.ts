import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { FastifyRequest } from 'fastify';
import { ForbiddenError, UnauthorizedError } from '../shared/errors.js';

export interface RequestAuthContext {
  authType: 'jwt' | 'm2m';
  userId: string;
  orgId: string;
  roles: string[];
  rawToken: string;
}

export type TokenVerifier = (token: string) => Promise<RequestAuthContext>;

export function createZitadelTokenVerifier(issuerUrl: string): TokenVerifier {
  const normalizedIssuer = issuerUrl.replace(/\/+$/, '');
  const jwks = createRemoteJWKSet(new URL(`${normalizedIssuer}/oauth/v2/keys`));

  return async (token: string): Promise<RequestAuthContext> => {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: normalizedIssuer,
      });

      const sub = typeof payload.sub === 'string' ? payload.sub : null;
      if (!sub) {
        throw new UnauthorizedError('JWT missing sub claim');
      }

      const orgId =
        (payload['urn:zitadel:iam:org:id'] as string | undefined) ??
        (payload['org_id'] as string | undefined) ??
        '';

      const projectRolesClaim = payload['urn:zitadel:iam:org:project:roles'] as
        | Record<string, unknown>
        | undefined;
      const roles = projectRolesClaim ? Object.keys(projectRolesClaim) : [];

      return {
        authType: payload['client_id'] && !payload['email'] ? 'm2m' : 'jwt',
        userId: sub,
        orgId,
        roles,
        rawToken: token,
      };
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      throw new UnauthorizedError('Invalid or expired bearer token');
    }
  };
}

export async function authenticateRequest(
  request: FastifyRequest,
  verifyToken: TokenVerifier
): Promise<RequestAuthContext> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing Bearer authorization header');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new UnauthorizedError('Empty Bearer token');
  }
  return verifyToken(token);
}

export function requireAnyRole(ctx: RequestAuthContext, allowedRoles: string[]): void {
  const hasRole = allowedRoles.some((r) => ctx.roles.includes(r));
  if (!hasRole) {
    throw new ForbiddenError(`Required one of roles: ${allowedRoles.join(', ')}`);
  }
}
