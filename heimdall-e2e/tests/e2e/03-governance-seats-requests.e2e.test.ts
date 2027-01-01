import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SignJWT,
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  type KeyLike,
} from 'jose';
import { Pool } from 'pg';
import { buildServer, type FastifyServerLike } from '../../../heimdall-api/dist/http/server.js';
import { PostgresAuditAdapter } from '../../../heimdall-api/dist/modules/audit/adapters/postgres-audit.adapter.js';
import { PostgresPolicyAdapter } from '../../../heimdall-api/dist/modules/authz/adapters/postgres-policy.adapter.js';
import { AuthzService } from '../../../heimdall-api/dist/modules/authz/application/authz.service.js';
import { PostgresPatAdapter } from '../../../heimdall-api/dist/modules/pats/adapters/postgres-pat.adapter.js';
import { PatService } from '../../../heimdall-api/dist/modules/pats/application/pat.service.js';
import { PostgresAccessRequestAdapter } from '../../../heimdall-api/dist/modules/requests/adapters/postgres-access-request.adapter.js';
import { AccessRequestService } from '../../../heimdall-api/dist/modules/requests/application/access-request.service.js';
import { PostgresSeatAdapter } from '../../../heimdall-api/dist/modules/seats/adapters/postgres-seat.adapter.js';
import { SeatService } from '../../../heimdall-api/dist/modules/seats/application/seat.service.js';
import { PostgresWorkspaceAdapter } from '../../../heimdall-api/dist/modules/workspaces/adapters/postgres-workspace.adapter.js';
import { WorkspaceService } from '../../../heimdall-api/dist/modules/workspaces/application/workspace.service.js';
import { InMemoryLruCacheAdapter } from '../../../heimdall-api/dist/shared/adapters/in-memory-cache.adapter.js';
import { loadE2eEnv } from '../helpers/env.js';

const { databaseUrl } = loadE2eEnv();
const TEST_ISSUER = 'http://localhost:8080';
const TEST_KID = 'e2e-gov-key-1';

describe('03 — Governança B2B E2E: Trava de Assentos & Solicitações de Acesso (PostgreSQL real)', () => {
  const runId = crypto.randomBytes(4).toString('hex');
  const orgId = `org_e2e_gov_${runId}`;
  const superAdminId = `super_admin_${runId}`;
  const companyOwnerId = `company_owner_${runId}`;

  let pool: Pool;
  let app: FastifyServerLike;
  let apiBaseUrl: string;
  let privateKey: KeyLike;

  async function issueJwt(params: { sub: string; orgId: string; roles: string[] }): Promise<string> {
    const rolesMap: Record<string, Record<string, string>> = {};
    for (const role of params.roles) {
      rolesMap[role] = { [params.orgId]: 'e2e-gov.local' };
    }
    return new SignJWT({
      'urn:zitadel:iam:org:id': params.orgId,
      'urn:zitadel:iam:org:project:roles': rolesMap,
      email: `${params.sub}@e2e.local`,
    })
      .setProtectedHeader({ alg: 'RS256', kid: TEST_KID })
      .setIssuer(TEST_ISSUER)
      .setSubject(params.sub)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });

    const { publicKey, privateKey: priv } = await generateKeyPair('RS256');
    privateKey = priv;
    const jwk = await exportJWK(publicKey);
    jwk.kid = TEST_KID;
    jwk.alg = 'RS256';
    jwk.use = 'sig';
    const localJwks = createLocalJWKSet({ keys: [jwk] });

    const cache = new InMemoryLruCacheAdapter();
    const audit = new PostgresAuditAdapter(pool);
    const authzService = new AuthzService(new PostgresPolicyAdapter(pool), cache, audit, 10);
    const patService = new PatService(new PostgresPatAdapter(pool), cache, audit, 15);
    const seatService = new SeatService(new PostgresSeatAdapter(pool), audit);
    const accessRequestService = new AccessRequestService(
      new PostgresAccessRequestAdapter(pool),
      audit,
      { seatService, authzService }
    );
    const workspaceService = new WorkspaceService(
      new PostgresWorkspaceAdapter(pool),
      {
        createOrganization: async () => ({ orgId }),
        syncProjectGrant: async () => {},
      },
      audit
    );

    app = await buildServer({
      authzService,
      patService,
      workspaceService,
      seatService,
      accessRequestService,
      auditLog: audit,
      logLevel: 'silent',
      verifyToken: async (token: string) => {
        const { payload } = await jwtVerify(token, localJwks, { issuer: TEST_ISSUER });
        const rolesObj = payload['urn:zitadel:iam:org:project:roles'] as
          | Record<string, unknown>
          | undefined;
        return {
          authType: 'jwt',
          userId: String(payload.sub),
          orgId: String(payload['urn:zitadel:iam:org:id'] ?? ''),
          roles: rolesObj ? Object.keys(rolesObj) : [],
          rawToken: token,
        };
      },
    });

    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    apiBaseUrl = address;

    // Cria workspace empresarial B2B base para os testes de governança
    await pool.query(
      `INSERT INTO workspaces (org_id, slug, name, type, owner_user_id)
       VALUES ($1, $2, $3, 'enterprise', $4)`,
      [orgId, `empresa-b2b-${runId}`, `Empresa B2B ${runId}`, companyOwnerId]
    );
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) {
      await pool.query('DELETE FROM audit_logs WHERE org_id = $1', [orgId]);
      await pool.query('DELETE FROM workspaces WHERE org_id = $1', [orgId]);
      await pool.end();
    }
  });

  it('impõe trava transacional de max_seats no PostgreSQL, bloqueia 3º usuário e libera após revogação', async () => {
    const superAdminToken = await issueJwt({
      sub: superAdminId,
      orgId,
      roles: ['platform:super_admin'],
    });
    const ownerToken = await issueJwt({
      sub: companyOwnerId,
      orgId,
      roles: ['org:owner'],
    });

    // 1. org:owner da empresa cliente NÃO pode alterar o próprio limite contratado
    const forbiddenQuota = await fetch(
      `${apiBaseUrl}/v1/workspaces/${orgId}/modules/ultron/quota`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ enabled: true, max_seats: 99 }),
      }
    );
    expect(forbiddenQuota.status).toBe(403);

    // 2. platform:super_admin (AuronForge) libera Ultron com limite de 2 assentos
    const setQuotaRes = await fetch(
      `${apiBaseUrl}/v1/workspaces/${orgId}/modules/ultron/quota`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${superAdminToken}`,
        },
        body: JSON.stringify({ enabled: true, max_seats: 2 }),
      }
    );
    expect(setQuotaRes.status).toBe(200);
    const quotaData = (await setQuotaRes.json()) as { maxSeats: number; usedSeats: number };
    expect(quotaData.maxSeats).toBe(2);
    expect(quotaData.usedSeats).toBe(0);

    // 3. org:owner atribui 2 funcionários (u1 e u2) -> sucesso
    for (const userId of [`emp_u1_${runId}`, `emp_u2_${runId}`]) {
      const res = await fetch(`${apiBaseUrl}/v1/workspaces/${orgId}/modules/ultron/seats`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ user_id: userId }),
      });
      expect(res.status).toBe(201);
    }

    // 4. 3º funcionário (u3) deve ser bloqueado com 403 seat_limit_reached
    const overLimitRes = await fetch(`${apiBaseUrl}/v1/workspaces/${orgId}/modules/ultron/seats`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ user_id: `emp_u3_${runId}` }),
    });
    expect(overLimitRes.status).toBe(403);
    const overLimitBody = (await overLimitRes.json()) as { code: string };
    expect(overLimitBody.code).toBe('seat_limit_reached');

    // 5. Revoga u1 -> libera 1 assento -> u3 consegue entrar
    const revokeRes = await fetch(
      `${apiBaseUrl}/v1/workspaces/${orgId}/modules/ultron/seats/emp_u1_${runId}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
      }
    );
    expect(revokeRes.status).toBe(204);

    const assignU3Res = await fetch(`${apiBaseUrl}/v1/workspaces/${orgId}/modules/ultron/seats`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ user_id: `emp_u3_${runId}` }),
    });
    expect(assignU3Res.status).toBe(201);

    // 6. Valida contagem final via GET /seats
    const summaryRes = await fetch(`${apiBaseUrl}/v1/workspaces/${orgId}/seats`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(summaryRes.status).toBe(200);
    const summaryBody = (await summaryRes.json()) as {
      seats: Array<{ moduleId: string; usedSeats: number; availableSeats: number; assignedUserIds: string[] }>;
    };
    const ultron = summaryBody.seats.find((s) => s.moduleId === 'ultron');
    expect(ultron?.usedSeats).toBe(2);
    expect(ultron?.availableSeats).toBe(0);
    expect(ultron?.assignedUserIds).toContain(`emp_u2_${runId}`);
    expect(ultron?.assignedUserIds).toContain(`emp_u3_${runId}`);
  });

  it('controla fluxo completo de solicitação de acesso (empresa solicita -> apenas super_admin aprova -> 409 se re-revisar)', async () => {
    const superAdminToken = await issueJwt({
      sub: superAdminId,
      orgId,
      roles: ['platform:super_admin'],
    });
    const ownerToken = await issueJwt({
      sub: companyOwnerId,
      orgId,
      roles: ['org:owner'],
    });

    // 1. Empresa abre solicitação de upgrade de assentos
    const submitRes = await fetch(`${apiBaseUrl}/v1/access-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({
        org_id: orgId,
        request_type: 'seat_upgrade',
        payload: { module_id: 'ultron', requested_max_seats: 10 },
        justification: 'Expansão do time de IA',
      }),
    });
    expect(submitRes.status).toBe(201);
    const created = (await submitRes.json()) as { id: string; status: string };
    expect(created.status).toBe('pending');

    // 2. org:owner tenta aprovar a própria solicitação -> 403 Forbidden
    const selfApproveRes = await fetch(`${apiBaseUrl}/v1/access-requests/${created.id}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${ownerToken}`,
      },
      body: JSON.stringify({ decision: 'approved' }),
    });
    expect(selfApproveRes.status).toBe(403);

    // 3. platform:super_admin aprova a solicitação -> 200 approved
    const approveRes = await fetch(`${apiBaseUrl}/v1/access-requests/${created.id}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdminToken}`,
      },
      body: JSON.stringify({
        decision: 'approved',
        review_note: 'Contrato validado pelo comercial',
      }),
    });
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as { status: string; reviewedBy: string };
    expect(approved.status).toBe('approved');
    expect(approved.reviewedBy).toBe(superAdminId);

    // 3b. Auto-execução deve ter atualizado max_seats do Ultron de 2 para 10 no PostgreSQL real!
    const seatsAfterUpgrade = await fetch(`${apiBaseUrl}/v1/workspaces/${orgId}/seats`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(seatsAfterUpgrade.status).toBe(200);
    const seatsBody = (await seatsAfterUpgrade.json()) as {
      seats: Array<{ moduleId: string; maxSeats: number }>;
    };
    expect(seatsBody.seats.find((s) => s.moduleId === 'ultron')?.maxSeats).toBe(10);

    // 3c. Trilha de auditoria (/v1/audit) deve conter os eventos registrados
    const auditRes = await fetch(`${apiBaseUrl}/v1/audit?org_id=${orgId}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { events: Array<{ eventType: string }> };
    const eventTypes = auditBody.events.map((e) => e.eventType);
    expect(eventTypes).toContain('access_request.approved');
    expect(eventTypes).toContain('seats.quota.updated');

    // 4. Tentar revisar novamente -> 409 Conflict
    const doubleReviewRes = await fetch(`${apiBaseUrl}/v1/access-requests/${created.id}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdminToken}`,
      },
      body: JSON.stringify({ decision: 'rejected' }),
    });
    expect(doubleReviewRes.status).toBe(409);
  });
});
