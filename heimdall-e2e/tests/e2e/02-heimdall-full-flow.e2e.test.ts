import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  type JSONWebKeySet,
  type KeyLike,
} from 'jose';
import { Pool } from 'pg';
import { HeimdallClient, HeimdallForbiddenError } from '@auronforge/heimdall';
import { buildServer, type FastifyServerLike } from '../../../heimdall-api/dist/http/server.js';
import { PostgresAuditAdapter } from '../../../heimdall-api/dist/modules/audit/adapters/postgres-audit.adapter.js';
import { PostgresPolicyAdapter } from '../../../heimdall-api/dist/modules/authz/adapters/postgres-policy.adapter.js';
import { AuthzService } from '../../../heimdall-api/dist/modules/authz/application/authz.service.js';
import { PostgresPatAdapter } from '../../../heimdall-api/dist/modules/pats/adapters/postgres-pat.adapter.js';
import { PatService } from '../../../heimdall-api/dist/modules/pats/application/pat.service.js';
import { PostgresWorkspaceAdapter } from '../../../heimdall-api/dist/modules/workspaces/adapters/postgres-workspace.adapter.js';
import { WorkspaceService } from '../../../heimdall-api/dist/modules/workspaces/application/workspace.service.js';
import { InMemoryLruCacheAdapter } from '../../../heimdall-api/dist/shared/adapters/in-memory-cache.adapter.js';
import { loadE2eEnv } from '../helpers/env.js';

const { databaseUrl } = loadE2eEnv();
const TEST_ISSUER = 'http://localhost:8080';
const TEST_KID = 'e2e-test-key-1';

interface WorkspaceResponse {
  orgId: string;
  slug: string;
  name: string;
  type: 'personal' | 'enterprise';
  ownerUserId: string;
  modules: string[];
}

interface GrantResponse {
  id: string;
  orgId: string;
  userId: string;
  moduleId: string;
  resourceType: string;
  resourceId: string;
  action: string;
  effect: 'allow' | 'deny';
}

interface CheckResponse {
  allowed: boolean;
  decision: 'allow' | 'deny';
  matched_grant_id: string | null;
  ttl_seconds: number;
}

interface CreatePatResponse {
  id: string;
  plainToken: string;
  tokenPrefix: string;
  orgId: string;
  name: string;
  allowedModules: string[];
  scopes: string[];
  resourceFilter: Record<string, string[]> | null;
}

interface IntrospectPatResponse {
  active: boolean;
  reason?: string;
  pat_id?: string;
  user_id?: string;
  org_id?: string;
  modules?: string[];
  roles?: string[];
  scopes?: string[];
  resource_filter?: Record<string, string[]> | null;
}

describe('02 — Fluxo Completo Heimdall E2E (PostgreSQL real + API + SDK TS)', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const testUserId = `e2e_user_${runId}`;
  const createdOrgIds: string[] = [];

  let pool: Pool;
  let app: FastifyServerLike;
  let apiBaseUrl: string;
  let privateKey: KeyLike;
  let localJwks: JSONWebKeySet;

  let personalOrgId = '';
  let enterpriseOrgId = '';
  let createdGrantId = '';
  let createdPatId = '';
  let createdPatToken = '';

  async function issueJwt(params: {
    sub: string;
    orgId?: string;
    roles?: string[];
    scope?: string;
    isM2m?: boolean;
  }): Promise<string> {
    const rolesMap: Record<string, Record<string, string>> = {};
    for (const role of params.roles ?? []) {
      rolesMap[role] = { [params.orgId ?? 'global']: 'e2e.auronforge.local' };
    }

    const payload: Record<string, unknown> = {
      ...(params.orgId ? { 'urn:zitadel:iam:org:id': params.orgId } : {}),
      ...(params.roles?.length ? { 'urn:zitadel:iam:org:project:roles': rolesMap } : {}),
      ...(params.scope ? { scope: params.scope } : {}),
      ...(params.isM2m ? { client_id: 'svc_heimdall_e2e' } : { email: `${params.sub}@e2e.local` }),
    };

    return new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: TEST_KID })
      .setIssuer(TEST_ISSUER)
      .setSubject(params.sub)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  async function apiRequest<T>(
    method: string,
    path: string,
    token: string,
    body?: unknown
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (res.status === 204) {
      return { status: 204, data: undefined as T };
    }

    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  beforeAll(async () => {
    const generated = await generateKeyPair('RS256');
    privateKey = generated.privateKey;
    const publicJwk = await exportJWK(generated.publicKey);
    publicJwk.kid = TEST_KID;
    publicJwk.use = 'sig';
    publicJwk.alg = 'RS256';
    localJwks = { keys: [publicJwk] };
    const jwksGetter = createLocalJWKSet(localJwks);

    pool = new Pool({ connectionString: databaseUrl, max: 5 });
    await pool.query('SELECT 1');

    const cache = new InMemoryLruCacheAdapter();
    const auditAdapter = new PostgresAuditAdapter(pool);
    const policyAdapter = new PostgresPolicyAdapter(pool);
    const patAdapter = new PostgresPatAdapter(pool);
    const workspaceRepo = new PostgresWorkspaceAdapter(pool);

    // Adapter IdP isolado para não criar organizações permanentes no Zitadel durante testes E2E
    let orgSeq = 0;
    const e2eIdpAdapter = {
      async createOrganization(input: { name: string; slug: string }) {
        orgSeq += 1;
        const orgId = `org_e2e_${runId}_${orgSeq}`;
        createdOrgIds.push(orgId);
        return { orgId };
      },
      async syncProjectGrant(_input: { orgId: string; enabledModules: string[] }) {
        return;
      },
    };

    const authzService = new AuthzService(policyAdapter, cache, auditAdapter, 10);
    const patService = new PatService(patAdapter, cache, auditAdapter, 15);
    const workspaceService = new WorkspaceService(workspaceRepo, e2eIdpAdapter, auditAdapter);

    app = await buildServer({
      authzService,
      patService,
      workspaceService,
      verifyToken: async (token: string) => {
        const { payload } = await jwtVerify(token, jwksGetter, { issuer: TEST_ISSUER });
        const sub = String(payload.sub);
        const orgId =
          (payload['urn:zitadel:iam:org:id'] as string | undefined) ??
          (payload['org_id'] as string | undefined) ??
          '';
        const rolesClaim = payload['urn:zitadel:iam:org:project:roles'] as
          | Record<string, unknown>
          | undefined;
        const roles = rolesClaim ? Object.keys(rolesClaim) : [];
        return {
          authType: payload['client_id'] && !payload['email'] ? 'm2m' : 'jwt',
          userId: sub,
          orgId,
          roles,
          rawToken: token,
        };
      },
      checkDb: async () => {
        await pool.query('SELECT 1');
        return true;
      },
      logLevel: 'silent',
    });

    apiBaseUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  });

  afterAll(async () => {
    try {
      if (pool && createdOrgIds.length > 0) {
        await pool.query('DELETE FROM audit_logs WHERE org_id = ANY($1::varchar[])', [
          createdOrgIds,
        ]);
        await pool.query('DELETE FROM workspaces WHERE org_id = ANY($1::varchar[])', [
          createdOrgIds,
        ]);
      }
    } finally {
      if (app) {
        await app.close();
      }
      if (pool) {
        await pool.end();
      }
    }
  });

  it('Jornada 1 (Híbrido): cria Workspace Pessoal e Workspace Empresarial (Empresa A) com org_id isolados', async () => {
    const userJwt = await issueJwt({
      sub: testUserId,
      roles: ['org:owner'],
    });

    // 1.1 Cria Workspace Pessoal
    const personalRes = await apiRequest<WorkspaceResponse>(
      'POST',
      '/v1/workspaces/personal',
      userJwt,
      {
        display_name: `Dev ${runId}`,
        default_modules: ['minerva'],
      }
    );
    expect(personalRes.status).toBe(200);
    expect(personalRes.data.type).toBe('personal');
    expect(personalRes.data.ownerUserId).toBe(testUserId);
    expect(personalRes.data.modules).toContain('minerva');
    personalOrgId = personalRes.data.orgId;

    // 1.2 Garante idempotência do Workspace Pessoal
    const personalAgain = await apiRequest<WorkspaceResponse>(
      'POST',
      '/v1/workspaces/personal',
      userJwt,
      {
        display_name: `Dev ${runId}`,
      }
    );
    expect(personalAgain.status).toBe(200);
    expect(personalAgain.data.orgId).toBe(personalOrgId);

    // 1.3 Cria Workspace Empresarial (Empresa A)
    const enterpriseRes = await apiRequest<WorkspaceResponse>(
      'POST',
      '/v1/workspaces',
      userJwt,
      {
        name: `Empresa A ${runId}`,
        slug: `empresa-a-${runId}`,
        enabled_modules: ['minerva', 'ultron'],
      }
    );
    expect(enterpriseRes.status).toBe(201);
    expect(enterpriseRes.data.type).toBe('enterprise');
    expect(enterpriseRes.data.modules).toEqual(expect.arrayContaining(['minerva', 'ultron']));
    enterpriseOrgId = enterpriseRes.data.orgId;

    // 1.4 Confirma isolamento de org_id no PostgreSQL real
    expect(personalOrgId).toBeTruthy();
    expect(enterpriseOrgId).toBeTruthy();
    expect(personalOrgId).not.toBe(enterpriseOrgId);

    const dbRows = await pool.query<{ org_id: string; type: string }>(
      'SELECT org_id, type FROM workspaces WHERE org_id = ANY($1::varchar[]) ORDER BY type',
      [[personalOrgId, enterpriseOrgId]]
    );
    expect(dbRows.rows).toHaveLength(2);
  });

  it('Jornada 2 & 3 (Permissão por Recurso): concede publish em minerva:project:proj_x, valida isolamento e revogação imediata', async () => {
    const adminJwt = await issueJwt({
      sub: `e2e_admin_${runId}`,
      orgId: enterpriseOrgId,
      roles: ['org:admin', 'module:minerva'],
    });
    const m2mJwt = await issueJwt({
      sub: 'svc_minerva',
      orgId: enterpriseOrgId,
      roles: ['module:minerva'],
      isM2m: true,
    });

    // 2.1 Concede publish no minerva:project:proj_x na Empresa A
    const grantRes = await apiRequest<GrantResponse>('POST', '/v1/authz/grants', adminJwt, {
      org_id: enterpriseOrgId,
      user_id: testUserId,
      module_id: 'minerva',
      resource_type: 'project',
      resource_id: 'proj_x',
      action: 'publish',
      effect: 'allow',
    });
    expect(grantRes.status).toBe(201);
    expect(grantRes.data.id).toBeTruthy();
    createdGrantId = grantRes.data.id;

    // 2.2 Confirma allowed=true para proj_x na Empresa A
    const allowProjX = await apiRequest<CheckResponse>('POST', '/v1/authz/check', m2mJwt, {
      org_id: enterpriseOrgId,
      user_id: testUserId,
      module_id: 'minerva',
      resource_type: 'project',
      resource_id: 'proj_x',
      action: 'publish',
    });
    expect(allowProjX.status).toBe(200);
    expect(allowProjX.data.allowed).toBe(true);
    expect(allowProjX.data.matched_grant_id).toBe(createdGrantId);

    // 2.3 Confirma allowed=false para proj_z na Empresa A
    const denyProjZ = await apiRequest<CheckResponse>('POST', '/v1/authz/check', m2mJwt, {
      org_id: enterpriseOrgId,
      user_id: testUserId,
      module_id: 'minerva',
      resource_type: 'project',
      resource_id: 'proj_z',
      action: 'publish',
    });
    expect(denyProjZ.status).toBe(200);
    expect(denyProjZ.data.allowed).toBe(false);

    // 2.4 Confirma allowed=false para proj_x no Workspace Pessoal (isolamento multi-tenant)
    const denyPersonal = await apiRequest<CheckResponse>('POST', '/v1/authz/check', m2mJwt, {
      org_id: personalOrgId,
      user_id: testUserId,
      module_id: 'minerva',
      resource_type: 'project',
      resource_id: 'proj_x',
      action: 'publish',
    });
    expect(denyPersonal.status).toBe(200);
    expect(denyPersonal.data.allowed).toBe(false);

    // 2.5 Valida também via @auronforge/heimdall (SDK TS)
    const sdkClient = new HeimdallClient({
      issuerUrl: TEST_ISSUER,
      heimdallApiUrl: apiBaseUrl,
      moduleId: 'minerva',
      serviceTokenProvider: async () => m2mJwt,
    });
    sdkClient.setLocalJwks(localJwks);

    const userEnterpriseJwt = await issueJwt({
      sub: testUserId,
      orgId: enterpriseOrgId,
      roles: ['module:minerva'],
    });
    const ctx = await sdkClient.verifyBearer(userEnterpriseJwt);
    sdkClient.assertModule(ctx, 'minerva');
    expect(
      await sdkClient.can(ctx, { resourceType: 'project', resourceId: 'proj_x', action: 'publish' })
    ).toBe(true);
    expect(
      await sdkClient.can(ctx, { resourceType: 'project', resourceId: 'proj_z', action: 'publish' })
    ).toBe(false);

    // 3.1 Revoga o grant e confirma que passa a ser false imediatamente (cache invalidado)
    const revokeRes = await apiRequest<void>(
      'DELETE',
      `/v1/authz/grants/${createdGrantId}?org_id=${encodeURIComponent(enterpriseOrgId)}`,
      adminJwt
    );
    expect(revokeRes.status).toBe(204);

    const afterRevoke = await apiRequest<CheckResponse>('POST', '/v1/authz/check', m2mJwt, {
      org_id: enterpriseOrgId,
      user_id: testUserId,
      module_id: 'minerva',
      resource_type: 'project',
      resource_id: 'proj_x',
      action: 'publish',
    });
    expect(afterRevoke.status).toBe(200);
    expect(afterRevoke.data.allowed).toBe(false);
  });

  it('Jornada 4 (Scoped PAT para MCP Local): cria PAT hmd_live_*, valida escopo de módulo/recurso e revogação', async () => {
    const userEnterpriseJwt = await issueJwt({
      sub: testUserId,
      orgId: enterpriseOrgId,
      roles: ['module:minerva', 'module:ultron'],
    });
    const m2mJwt = await issueJwt({
      sub: 'svc_mcp_gateway',
      orgId: enterpriseOrgId,
      roles: ['module:minerva'],
      isM2m: true,
    });

    // 4.1 Cria PAT restrito à minerva e proj_x
    const createPatRes = await apiRequest<CreatePatResponse>(
      'POST',
      '/v1/pats',
      userEnterpriseJwt,
      {
        name: `MCP Local Minerva ${runId}`,
        allowed_modules: ['minerva'],
        scopes: ['minerva:read', 'minerva:publish'],
        resource_filter: { 'minerva:project': ['proj_x'] },
        expires_in_days: 7,
      }
    );
    expect(createPatRes.status).toBe(201);
    expect(createPatRes.data.plainToken.startsWith('hmd_live_')).toBe(true);
    createdPatId = createPatRes.data.id;
    createdPatToken = createPatRes.data.plainToken;

    // 4.2 Introspecção ativa para minerva
    const introspectMinerva = await apiRequest<IntrospectPatResponse>(
      'POST',
      '/v1/pats/introspect',
      m2mJwt,
      {
        token: createdPatToken,
        target_module: 'minerva',
      }
    );
    expect(introspectMinerva.status).toBe(200);
    expect(introspectMinerva.data.active).toBe(true);
    expect(introspectMinerva.data.pat_id).toBe(createdPatId);
    expect(introspectMinerva.data.org_id).toBe(enterpriseOrgId);
    expect(introspectMinerva.data.user_id).toBe(testUserId);
    expect(introspectMinerva.data.modules).toEqual(['minerva']);
    expect(introspectMinerva.data.resource_filter).toEqual({ 'minerva:project': ['proj_x'] });

    // 4.3 Introspecção inativa (module_not_allowed) para ultron
    const introspectUltron = await apiRequest<IntrospectPatResponse>(
      'POST',
      '/v1/pats/introspect',
      m2mJwt,
      {
        token: createdPatToken,
        target_module: 'ultron',
      }
    );
    expect(introspectUltron.status).toBe(200);
    expect(introspectUltron.data.active).toBe(false);
    expect(introspectUltron.data.reason).toBe('module_not_allowed');

    // 4.4 Valida PAT via @auronforge/heimdall (SDK TS)
    const minervaSdk = new HeimdallClient({
      issuerUrl: TEST_ISSUER,
      heimdallApiUrl: apiBaseUrl,
      moduleId: 'minerva',
      serviceTokenProvider: async () => m2mJwt,
      patCacheTtlSeconds: 0,
    });
    const patCtx = await minervaSdk.verifyBearer(createdPatToken);
    expect(patCtx.authType).toBe('pat');
    expect(patCtx.orgId).toBe(enterpriseOrgId);
    expect(
      await minervaSdk.can(patCtx, {
        resourceType: 'project',
        resourceId: 'proj_z',
        action: 'publish',
      })
    ).toBe(false);

    const ultronSdk = new HeimdallClient({
      issuerUrl: TEST_ISSUER,
      heimdallApiUrl: apiBaseUrl,
      moduleId: 'ultron',
      serviceTokenProvider: async () => m2mJwt,
      patCacheTtlSeconds: 0,
    });
    await expect(ultronSdk.verifyBearer(createdPatToken)).rejects.toBeInstanceOf(
      HeimdallForbiddenError
    );

    // 4.5 Revoga PAT via DELETE /v1/pats/:id e confirma active=false (revoked)
    const revokePatRes = await apiRequest<void>(
      'DELETE',
      `/v1/pats/${createdPatId}`,
      userEnterpriseJwt
    );
    expect(revokePatRes.status).toBe(204);

    const afterRevoke = await apiRequest<IntrospectPatResponse>(
      'POST',
      '/v1/pats/introspect',
      m2mJwt,
      {
        token: createdPatToken,
        target_module: 'minerva',
      }
    );
    expect(afterRevoke.status).toBe(200);
    expect(afterRevoke.data.active).toBe(false);
    expect(afterRevoke.data.reason).toBe('revoked');
  });
});
