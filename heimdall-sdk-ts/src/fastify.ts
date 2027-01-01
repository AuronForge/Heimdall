import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { HeimdallClient } from './client.js';
import { HeimdallForbiddenError, HeimdallUnauthorizedError } from './errors.js';
import type { AuthContext } from './types.js';

declare module 'fastify' {
  interface FastifyRequest {
    heimdallAuth?: AuthContext;
  }
}

export function registerMcpProtectedResourceRoute(
  app: FastifyInstance,
  client: HeimdallClient
): void {
  app.get('/.well-known/oauth-protected-resource', async () => {
    return client.protectedResourceMetadata();
  });
}

export function createRequireModuleHook(
  client: HeimdallClient,
  moduleId: string = client.moduleId
) {
  return async function heimdallAuthPreHandler(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    try {
      const token = client.extractBearerToken(request.headers.authorization);
      const ctx = await client.verifyBearer(token);
      client.assertModule(ctx, moduleId);
      request.heimdallAuth = ctx;
    } catch (err) {
      if (err instanceof HeimdallUnauthorizedError) {
        return reply
          .status(401)
          .header('WWW-Authenticate', client.wwwAuthenticateHeader())
          .send({
            code: err.code,
            message: err.message,
          });
      }
      if (err instanceof HeimdallForbiddenError) {
        return reply.status(403).send({
          code: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  };
}
