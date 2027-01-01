# `@auronforge/heimdall` (`heimdall-sdk-ts` v0.1.0)

SDK TypeScript *plug and play* para integrar módulos Node.js / Fastify / Next.js ao **Heimdall** (Identity & Authorization Provider da AuronForge).

## Recursos
- Validação unificada de **JWT (OIDC / OAuth 2.1 / Token Exchange via JWKS)** e **Scoped PATs (`hmd_live_*`)** com cache curto em memória.
- Checagem de Camada 1 (`assertModule`) e Camada 2 por recurso (`can` / `assertCan` via `/v1/authz/check`).
- Suporte nativo a **RFC 8693 Token Exchange** (`exchangeToken`) e **M2M Client Credentials** (`getM2mToken`).
- Plugin Fastify pronto expondo `/.well-known/oauth-protected-resource` (RFC 9728 — MCP OAuth 2.1).

## Exemplo rápido (Fastify)

```ts
import Fastify from 'fastify';
import { HeimdallClient } from '@auronforge/heimdall';
import {
  createRequireModuleHook,
  registerMcpProtectedResourceRoute,
} from '@auronforge/heimdall/fastify';

const heimdall = new HeimdallClient({
  issuerUrl: 'http://localhost:8080',
  moduleId: 'ultron',
  resourceUrl: 'http://localhost:3001/mcp',
  clientId: process.env.HEIMDALL_CLIENT_ID,
  clientSecret: process.env.HEIMDALL_CLIENT_SECRET,
});

const app = Fastify();
registerMcpProtectedResourceRoute(app, heimdall);

app.post(
  '/projects/:projectId/publish',
  { preHandler: createRequireModuleHook(heimdall, 'ultron') },
  async (req) => {
    const ctx = req.heimdallAuth!;
    await heimdall.assertCan(ctx, {
      resourceType: 'project',
      resourceId: (req.params as { projectId: string }).projectId,
      action: 'publish',
    });

    // Chamar a Minerva em nome do usuário (RFC 8693 Token Exchange)
    const delegatedToken = await heimdall.exchangeToken(ctx.rawToken, {
      targetModule: 'minerva',
    });

    return { ok: true, orgId: ctx.orgId, delegated: Boolean(delegatedToken) };
  }
);
```
