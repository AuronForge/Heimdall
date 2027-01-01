# Contratos Técnicos Pré-Código — Heimdall (AuronForge)

Este documento especifica os **contratos de dados, APIs HTTP/OpenAPI, protocolo MCP-First, mapeamento no Zitadel e interfaces Hexagonais (Ports)** que servem de fonte única de verdade para `heimdall-api`, `heimdall-web`, `heimdall-sdk-ts`, `heimdall-sdk-python` e `heimdall-e2e`.

---

## 1. Modelagem de Dados PostgreSQL (`heimdall-api`)

> [!IMPORTANT]
> Todas as tabelas de autorização, PATs e auditoria carregam `org_id` obrigatório e índices compostos começando por `org_id`, garantindo isolamento multi-tenant estrito e consultas p95 < 10 ms.

```sql
-- ============================================================
-- 1. WORKSPACES (Metadados locais sincronizados com Zitadel Orgs)
-- ============================================================
CREATE TYPE workspace_type AS ENUM ('personal', 'enterprise');
CREATE TYPE workspace_status AS ENUM ('active', 'suspended', 'archived');

CREATE TABLE workspaces (
    org_id          VARCHAR(64) PRIMARY KEY, -- Mesmo ID da Organization no Zitadel
    slug            VARCHAR(80) NOT NULL UNIQUE,
    name            VARCHAR(120) NOT NULL,
    type            workspace_type NOT NULL,
    owner_user_id   VARCHAR(64) NOT NULL,    -- sub do Zitadel
    status          workspace_status NOT NULL DEFAULT 'active',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_workspaces_owner ON workspaces (owner_user_id, type);

-- Módulos contratados/habilitados por Workspace (espelho do Project Grant no Zitadel)
CREATE TABLE workspace_modules (
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    module_id       VARCHAR(64) NOT NULL,    -- ex: 'ultron', 'minerva'
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    plan_tier       VARCHAR(32) NOT NULL DEFAULT 'standard',
    granted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (org_id, module_id)
);

-- ============================================================
-- 2. RESOURCE AUTHZ (Camada 2 — PDP por Recurso/Projeto)
-- ============================================================
CREATE TABLE resource_grants (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    user_id         VARCHAR(64) NOT NULL,    -- sub do Zitadel
    module_id       VARCHAR(64) NOT NULL,    -- ex: 'minerva'
    resource_type   VARCHAR(64) NOT NULL,    -- ex: 'project', 'agent', 'knowledge_base'
    resource_id     VARCHAR(128) NOT NULL,   -- ex: 'proj_x' ou '*' (wildcard no módulo)
    action          VARCHAR(64) NOT NULL,    -- ex: 'read', 'write', 'publish', 'admin'
    effect          VARCHAR(8) NOT NULL DEFAULT 'allow' CHECK (effect IN ('allow', 'deny')),
    granted_by      VARCHAR(64) NOT NULL,
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (org_id, user_id, module_id, resource_type, resource_id, action)
);

-- Índice crítico para POST /v1/authz/check
CREATE INDEX idx_resource_grants_lookup
    ON resource_grants (org_id, user_id, module_id, resource_type, resource_id, action);

-- ============================================================
-- 3. SCOPED PATs (MCP Local / CLI / Headless)
-- ============================================================
CREATE TABLE personal_access_tokens (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL REFERENCES workspaces(org_id) ON DELETE CASCADE,
    user_id         VARCHAR(64) NOT NULL,
    name            VARCHAR(100) NOT NULL,   -- ex: 'MCP Cursor - Empresa A'
    token_prefix    VARCHAR(20) NOT NULL UNIQUE, -- ex: 'hmd_live_9f8a2c' (para lookup rápido)
    token_hash      VARCHAR(128) NOT NULL,   -- SHA-256 hex do segredo completo
    allowed_modules TEXT[] NOT NULL,         -- ex: ARRAY['minerva', 'ultron']
    scopes          TEXT[] NOT NULL,         -- ex: ARRAY['minerva:read', 'minerva:publish']
    resource_filter JSONB,                   -- Opcional: {"minerva:project": ["proj_x"]}
    last_used_at    TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_pats_user_org ON personal_access_tokens (org_id, user_id) WHERE revoked_at IS NULL;

-- ============================================================
-- 4. AUDIT LOGS (Trilha de Autorização e Gestão)
-- ============================================================
CREATE TABLE audit_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          VARCHAR(64) NOT NULL,
    actor_user_id   VARCHAR(64) NOT NULL,
    actor_module    VARCHAR(64),             -- preenchido em chamadas delegadas (act)
    event_type      VARCHAR(80) NOT NULL,    -- ex: 'pat.created', 'grant.revoked', 'authz.denied'
    target_type     VARCHAR(64),
    target_id       VARCHAR(128),
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_org_time ON audit_logs (org_id, created_at DESC);
```

---

## 2. Contratos HTTP / OpenAPI (`heimdall-api` v1)

Todos os endpoints vivem sob `https://auth.auronforge.ai/v1` e retornam erros padronizados em **RFC 9457 (Problem Details JSON)**.

### 2.1 AuthZ PDP (Camada 2 — chamado pelos 5 módulos via token M2M)

#### `POST /v1/authz/check`
Verifica se um usuário tem permissão para executar uma ação em um recurso específico dentro de um workspace.

- **Auth:** `Bearer <M2M JWT do módulo>`
- **Request:**
```json
{
  "org_id": "org_empresa_a",
  "user_id": "user_294810",
  "module_id": "minerva",
  "resource_type": "project",
  "resource_id": "proj_x",
  "action": "publish"
}
```
- **Response `200 OK`:**
```json
{
  "allowed": true,
  "decision": "allow",
  "matched_grant_id": "c7a2e410-...",
  "ttl_seconds": 10
}
```
*(Regra de avaliação: `deny` explícito sempre vence `allow`; `org:owner` / `<module>:admin` podem receber bypass configurável ou grant wildcard `*`.)*

#### `POST /v1/authz/check-batch`
Permite que um módulo filtre listas de recursos (ex.: listar apenas projetos que o usuário pode ver) em 1 única chamada HTTP (até 100 itens).

#### `POST /v1/authz/grants` & `DELETE /v1/authz/grants/{grantId}`
Cria ou revoga permissões de recurso (exige `org:admin` ou `<module>:admin` no `org_id` alvo). Ao revogar, invalida imediatamente a chave no `CachePort`.

---

### 2.2 Scoped PATs (MCP Local / CLI / Headless)

#### `POST /v1/pats`
Cria um PAT estritamente amarrado ao `org_id` do JWT do usuário solicitante.
- **Request:**
```json
{
  "name": "Minerva MCP Local - Projeto X",
  "allowed_modules": ["minerva"],
  "scopes": ["minerva:read", "minerva:publish"],
  "resource_filter": {
    "minerva:project": ["proj_x"]
  },
  "expires_in_days": 30
}
```
- **Response `201 Created`:** retorna o `plain_token` (`hmd_live_<prefix>_<random32>`) **uma única vez**.

#### `POST /v1/pats/introspect`
Chamado pelos SDKs (`@auronforge/heimdall` e `auronforge-heimdall`) quando detectam um Bearer começando com `hmd_`.
- **Auth:** `Bearer <M2M JWT do módulo>`
- **Request:**
```json
{
  "token": "hmd_live_9f8a2c_...",
  "target_module": "minerva"
}
```
- **Response `200 OK` (Ativo):**
```json
{
  "active": true,
  "pat_id": "b19d...",
  "user_id": "user_294810",
  "org_id": "org_empresa_a",
  "modules": ["minerva"],
  "roles": ["module:minerva"],
  "scopes": ["minerva:read", "minerva:publish"],
  "resource_filter": { "minerva:project": ["proj_x"] },
  "expires_at": "2027-01-30T17:00:00Z"
}
```

#### `GET /v1/pats` & `DELETE /v1/pats/{patId}`
Lista os PATs do usuário no `org_id` ativo (sem expor o segredo) e revoga instantaneamente (com invalidação de cache).

---

### 2.3 Workspaces & Entitlements (Control Plane)

| Método & Rota | Quem chama | Comportamento |
| :--- | :--- | :--- |
| `POST /v1/workspaces/personal` | Onboarding / Login Hook | Cria a Organization pessoal no Zitadel + registro em `workspaces` (idempotente por `user_id`). |
| `POST /v1/workspaces` | Usuário autenticado / Admin | Cria uma Organization empresarial (ex.: `Empresa A`), atribui `org:owner` ao criador e aplica Project Grant inicial. |
| `PUT /v1/workspaces/{orgId}/modules` | Platform Admin / Billing | Ativa ou desativa módulos contratados (`workspace_modules` + atualiza Project Grant no Zitadel). |
| `POST /v1/workspaces/{orgId}/invitations` | `org:owner` / `org:admin` | Convida usuário por e-mail para o workspace com papéis definidos. |

---

## 3. Contratos MCP-First & `AuthContext` Unificado

### 3.1 Descoberta OAuth 2.1 para Clientes MCP Remotos (RFC 9728)
Cada módulo MCP (via `auronforge-heimdall` ou `@auronforge/heimdall`) expõe automaticamente o endpoint:

`GET https://<modulo>.auronforge.ai/.well-known/oauth-protected-resource`
```json
{
  "resource": "https://minerva.auronforge.ai/mcp",
  "authorization_servers": ["https://auth.auronforge.ai"],
  "bearer_methods_supported": ["header"],
  "scopes_supported": [
    "openid",
    "profile",
    "email",
    "urn:zitadel:iam:org:project:id:zitadel:aud"
  ]
}
```
Quando uma chamada MCP chega sem credencial válida, o SDK responde:
```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://minerva.auronforge.ai/.well-known/oauth-protected-resource"
```

### 3.2 `AuthContext` Unificado nos SDKs (TS e Python)
Independente de a requisição chegar via **JWT OIDC (Browser / MCP OAuth 2.1)**, **Token Exchange (Módulo A → Módulo B)** ou **Scoped PAT (`hmd_live_*`)**, o código de negócio dos 5 módulos recebe exatamente o mesmo objeto:

```ts
export interface AuthContext {
  authType: "jwt" | "pat" | "m2m";
  userId: string;               // sub (ou service_account_id em M2M puro)
  orgId: string;                // Workspace ativo (Pessoal ou Empresa) — OBRIGATÓRIO
  modules: string[];            // Módulos habilitados neste workspace (ex: ["ultron", "minerva"])
  roles: string[];              // Papéis no workspace/módulo (ex: ["minerva:editor"])
  scopes: string[];             // Escopos ativos
  actorModule?: string;         // Preenchido via claim `act` em Token Exchange (ex: "ultron")
  patId?: string;               // Preenchido quando autenticado via Scoped PAT
  resourceFilter?: Record<string, string[]>; // Restrição adicional de PAT, se houver
  rawToken: string;             // Token original (usado para Token Exchange)
}
```

---

## 4. Mapeamento Declarativo no Zitadel

| Conceito Zitadel | Como usamos no Heimdall |
| :--- | :--- |
| **Instance** | `Heimdall (AuronForge)` — `https://auth.auronforge.ai` |
| **Org Raiz** | `AuronForge Platform` — dona do Project principal |
| **Project** | `AuronForge Hub` — concentra as roles dos 5 módulos |
| **Convenção de Roles** | `org:owner`, `org:admin`, `org:member` • `module:<id>` (entitlement) • `<id>:admin`, `<id>:editor`, `<id>:viewer` |
| **Organizations (Tenants)** | 1 Org por empresa (`AuronForge`, `Empresa A`, ...) + 1 Org por Workspace Pessoal (`personal_<user>`) |
| **Project Grants** | Define **exatamente quais roles `module:<id>`** cada Organization tem direito de atribuir e usar |
| **Apps OIDC** | `heimdall-web` (PKCE), `hub-web` (PKCE), e clientes MCP (PKCE + Resource Indicators) |
| **Service Accounts (M2M)** | 1 Machine User por módulo (`svc_ultron`, `svc_minerva`, `svc_module_3`, `svc_module_4`, `svc_module_5`) com **JWT Profile** e permissão de **Token Exchange (RFC 8693)** |

---

## 5. Interfaces Hexagonais (Ports) do `heimdall-api`

```ts
// Port 1: Isola totalmente o Zitadel do domínio
export interface IdentityProviderPort {
  createOrganization(input: { name: string; slug: string }): Promise<{ orgId: string }>;
  syncProjectGrant(input: { orgId: string; enabledModules: string[] }): Promise<void>;
  assignMemberRoles(input: { orgId: string; userId: string; roles: string[] }): Promise<void>;
  inviteUser(input: { orgId: string; email: string; roles: string[] }): Promise<{ invitationId: string }>;
}

// Port 2: Isola o motor de políticas (Postgres hoje -> OpenFGA no futuro)
export interface PolicyEnginePort {
  check(input: PolicyCheckInput): Promise<PolicyCheckResult>;
  checkBatch(inputs: PolicyCheckInput[]): Promise<PolicyCheckResult[]>;
  grant(input: ResourceGrantInput): Promise<{ grantId: string }>;
  revoke(input: { orgId: string; grantId: string }): Promise<void>;
}

// Port 3: Cache curto com invalidação (InMemory LRU hoje -> Redis em produção)
export interface CachePort {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
  delByPrefix(prefix: string): Promise<void>;
}
```
