# Heimdall E2E (`heimdall-e2e`)

Suíte de testes ponta a ponta (E2E) para validar o ecossistema **Heimdall** (`heimdall-infra` + `heimdall-api` + `heimdall-sdk-ts` + `heimdall-sdk-python`).

## Pré-requisitos

1. **Infraestrutura local em execução** (`heimdall-infra`):
   - Caddy Gateway + Zitadel acessíveis em `http://localhost:8080`
   - PostgreSQL 16 acessível em `localhost:5432` com database `heimdall` migrado (`001_initial_schema.sql`)
2. **Build prévio dos pacotes TypeScript irmãos** (`heimdall-api` e `heimdall-sdk-ts`).
3. **Node.js 22+** e **Python 3.10+** (ou o `.venv` do `heimdall-sdk-python`).

## Configuração

Copie `.env.example` para `.env` se quiser sobrescrever os padrões. Caso não exista `.env`, a suíte carrega automaticamente `DATABASE_URL` e `ZITADEL_ISSUER_URL` a partir de `../heimdall-api/.env` ou `../heimdall-infra/.env`.

## Instalação

No PowerShell (Windows):

```powershell
$env:NODE_OPTIONS='--use-system-ca'
npm.cmd install --no-audit --no-fund
```

## Execução dos Testes

### Typecheck (TypeScript)

```powershell
npm.cmd run typecheck
```

### Suíte completa TypeScript (Vitest)

```powershell
npm.cmd run test:e2e
```

- `npm.cmd run test:infra` — executa `tests/e2e/01-infra-gateway.e2e.test.ts`:
  - `GET /healthz` (`200 ok`)
  - `GET /.well-known/openid-configuration` (`issuer`, `authorization_endpoint`, `token_endpoint`, `jwks_uri`)
  - `GET /oauth/v2/keys` (chaves JWKS válidas)
- `npm.cmd run test:flow` — executa `tests/e2e/02-heimdall-full-flow.e2e.test.ts`:
  - **Jornada 1 (Híbrido):** Workspace Pessoal (`personal`) + Workspace Empresarial (`Empresa A`) com `org_id` isolados no PostgreSQL real
  - **Jornada 2 & 3 (Permissão por Recurso):** Grant `publish` em `minerva:project:proj_x`, validação de isolamento (`proj_z` e Workspace Pessoal negados), validação com `@auronforge/heimdall` e revogação imediata
  - **Jornada 4 (Scoped PAT para MCP Local):** Criação de PAT `hmd_live_*`, introspecção ativa para `minerva`, `module_not_allowed` para `ultron`, filtro por recurso e revogação (`revoked`)
  - Limpeza automática em `afterAll` de todos os dados temporários inseridos no PostgreSQL `heimdall`

### Suíte Python (Pytest — `auronforge-heimdall`)

```powershell
..\heimdall-sdk-python\.venv\Scripts\pytest.exe python\test_mcp_e2e.py -v
```

Valida o `auronforge-heimdall` contra o discovery OIDC e JWKS reais do Zitadel (`http://localhost:8080`), metadados RFC 9728 (`/.well-known/oauth-protected-resource`) e fluxo MCP Auth (`FastAPI` + `HeimdallMCPAuth`).
