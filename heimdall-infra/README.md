# heimdall-infra

Infraestrutura local e provisionamento declarativo da plataforma **Heimdall** — o Identity & Authorization Provider do ecossistema **AuronForge**, baseado em **Zitadel**.

---

## Arquitetura Resumida (Fase 1)

```text
                    ┌────────────────────────────────────────┐
                    │       Caddy Reverse Proxy (:8080)      │
                    └───────────┬────────────────┬───────────┘
                                │                │
   /oauth/*, /oidc/*,           │                │  /v1/*
   /.well-known/*, /management/*│                │
   /auth/*, /admin/*, /ui/*     ▼                ▼
                    ┌──────────────────┐  ┌──────────────────┐
                    │     Zitadel      │  │   heimdall-api   │
                    │  (IdP / OIDC)    │  │  (placeholder)   │
                    └────────┬─────────┘  └────────┬─────────┘
                             │                     │
                      DB: zitadel            DB: heimdall
                             │                     │
                    ┌────────▼─────────────────────▼─────────┐
                    │            PostgreSQL 16               │
                    │      (bancos isolados por domínio)     │
                    └────────────────────────────────────────┘
                                        │
                    ┌───────────────────▼────────────────────┐
                    │                Redis 7                 │
                    │   (cache de tokens / revogação / rate) │
                    └────────────────────────────────────────┘
```

### Componentes

| Serviço | Imagem | Função |
| --- | --- | --- |
| **PostgreSQL 16** | `postgres:16-alpine` | Armazenamento relacional com dois bancos isolados (`zitadel` e `heimdall`) criados via `postgres/init-dbs.sql`. |
| **Redis 7** | `redis:7-alpine` | Cache leve para sessões, introspecção/revogação e rate limiting. |
| **Zitadel** | `ghcr.io/zitadel/zitadel:latest` | Identity Provider (OIDC/OAuth 2.1, M2M, Organizations, Project Grants e Roles). |
| **Caddy** | `caddy:2-alpine` | Reverse proxy local unificando Zitadel e `heimdall-api` em um único ponto de entrada (`:8080`). |

### Roteamento do Caddy (`caddy/Caddyfile`)

- `/oauth/*`, `/oidc/*`, `/.well-known/*`, `/management/*`, `/auth/*`, `/admin/*`, `/ui/*` → **Zitadel** (`h2c://zitadel:8080`)
- `/v1/*` → **heimdall-api** (`${HEIMDALL_API_UPSTREAM}`, padrão `host.docker.internal:3000`)
- `/healthz` → Healthcheck do proxy

---

## Pré-requisitos

- **Docker** e **Docker Compose** (v2+)
- **Node.js 20+** (para executar `zitadel/bootstrap.mjs` sem dependências externas)

---

## Configuração Inicial

1. Crie o arquivo `.env` a partir do template:

```bash
cp .env.example .env
```

2. Gere uma `ZITADEL_MASTERKEY` com **exatamente 32 caracteres**:

- **Node.js:**
  ```bash
  node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
  ```
- **PowerShell:**
  ```powershell
  -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object {[char]$_})
  ```
- **OpenSSL:**
  ```bash
  openssl rand -hex 16
  ```

3. Preencha as senhas e a `ZITADEL_MASTERKEY` no `.env`.

---

## Subindo a Stack Local

```bash
docker compose up -d
```

Verifique o status e a saúde dos containers:

```bash
docker compose ps
```

A console do Zitadel ficará acessível via Caddy em `http://localhost:8080/ui/console`.

---

## Provisionamento Declarativo (Bootstrap)

O arquivo [`zitadel/modules.config.json`](zitadel/modules.config.json) define os 5 módulos do Hub AuronForge:

- `ultron`
- `minerva`
- `module_3` *(placeholder pronto para renomear)*
- `module_4` *(placeholder pronto para renomear)*
- `module_5` *(placeholder pronto para renomear)*

Cada módulo declara seu `entitlementRole` (`module:*`), roles específicas (`*:admin`, `*:operator`, `*:viewer`), `serviceAccount` (M2M / RFC 8693 Token Exchange) e URL `mcpProtectedResource`.

### 1. Validar o plano sem Zitadel rodando (`--dry-run`)

```bash
node zitadel/bootstrap.mjs --dry-run
```

### 2. Executar o provisionamento real (idempotente)

Quando o Zitadel subir pela primeira vez, ele gera o PAT da service account de bootstrap em `./machinekey/bootstrap-pat.txt`. Você pode usar esse arquivo automaticamente ou definir `ZITADEL_PAT` no ambiente:

```bash
# Usando ./machinekey/bootstrap-pat.txt automaticamente
node zitadel/bootstrap.mjs

# Ou informando URL e PAT explicitamente
ZITADEL_URL=http://localhost:8080 ZITADEL_PAT=<seu-token> node zitadel/bootstrap.mjs
```

O script é **idempotente**: pode ser reexecutado com segurança sempre que novos módulos ou roles forem adicionados em `zitadel/modules.config.json`.

---

## Próximos Passos

1. **Integrar `heimdall-api`** na porta `3000` (ou como serviço adicional no `docker-compose.yml`) conectada ao banco isolado `heimdall` e exposta via `/v1/*` no Caddy.
2. **Configurar RFC 8693 Token Exchange** e metadados `/.well-known/oauth-protected-resource` para os servidores MCP de cada módulo.
3. **Renomear os placeholders** (`module_3`, `module_4`, `module_5`) em `zitadel/modules.config.json` conforme os novos domínios do Hub AuronForge forem definidos, e reexecutar `node zitadel/bootstrap.mjs`.
4. **Hardening para produção**: habilitar TLS real no Caddy, secrets manager (sem `.env` local) e backups automatizados do PostgreSQL.


---

## Atualizações de Infraestrutura (E-mail, Observabilidade & Produção)

### E-mail Transacional (Mailpit Dev / Resend Prod)
- **Desenvolvimento local:** container `heimdall-mailpit` (SMTP `:1025`, caixa de entrada web em `http://localhost:8025`), configurado automaticamente no Zitadel via `zitadel/bootstrap.mjs`.
- **Produção:** configure `SMTP_HOST=smtp.resend.com:587`, `SMTP_USER=resend`, `SMTP_TLS=true` e `SMTP_PASSWORD=re_...` no `.env` e re-execute `node zitadel/bootstrap.mjs`.

### Observabilidade (`--profile observability`)
```bash
docker compose --profile observability up -d
```
- **Prometheus (`:9090`):** scrape automático de `/v1/metrics` + regras em `observability/alerts.yml`.
- **Grafana (`:3001`):** datasources Prometheus + Loki pré-provisionados e dashboard `Heimdall — Identity, AuthZ & Governance Overview`.
- **Loki (`:3100`) + Promtail:** agregação centralizada dos logs Docker de todos os containers `heimdall-*`.

### Produção & Backup
- **Reverse Proxy TLS:** `caddy/Caddyfile.prod` (Let's Encrypt para `auth.auronforge.ai` + headers de segurança).
- **Backup PostgreSQL (`zitadel` + `heimdall`):** `.\postgres\backup.ps1` (Windows) ou `./postgres/backup.sh` (Linux).
