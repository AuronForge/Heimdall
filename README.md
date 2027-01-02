# Heimdall by AuronForge — Identity & Authorization Control Plane

Plataforma centralizada de **Identidade (OIDC / OAuth 2.1)**, **Autorização Multi-Tenant Híbrida (Pessoal ↔ Empresas)**, **Governança B2B (Assentos & Solicitações)** e **Proteção MCP-First** para o **AuronForge AI Hub** (`Ultron`, `Minerva`, `Jarvis`, `Pandora` e `Alexandria`).

---

## Repositórios & Estrutura

| Pasta / Repositório | Stack | Responsabilidade |
| :--- | :--- | :--- |
| [`heimdall-infra/`](./heimdall-infra/README.md) | Docker Compose + Zitadel + Postgres 16 + Redis 7 + Caddy + Mailpit + Prometheus + Grafana + Loki/Promtail | Infraestrutura completa, bootstrap declarativo do Zitadel (5 módulos, 24 roles, SAs M2M, App OIDC, SMTP, Branding), TLS prod (`Caddyfile.prod`) e backups. |
| [`heimdall-api/`](./heimdall-api/README.md) | TypeScript + Node.js + Fastify (Hexagonal) | Control Plane, PDP Camada 2 (`/v1/authz`), Scoped PATs (`/v1/pats`), Workspaces (`/v1/workspaces`), Assentos transacionais (`/v1/workspaces/:orgId/seats`), Solicitações com auto-execução (`/v1/access-requests`), Auditoria (`/v1/audit`), Resiliência (Circuit Breaker + Redis Fail-Open + Rate Limit) e Métricas Prometheus (`/v1/metrics`). |
| [`heimdall-web/`](./heimdall-web/README.md) | React + TypeScript + Vite | Portal Self-Service & Admin (7 abas: Módulos, Assentos & Equipe, Solicitações, Scoped PATs, Permissões por Recurso, Auditoria e Workspaces) com OIDC PKCE (`/callback`) e Branding oficial AuronForge. |
| [`heimdall-sdk-ts/`](./heimdall-sdk-ts/README.md) | TypeScript (`@auronforge/heimdall`) | SDK *plug and play* para Node/Fastify/Next.js (plugado em **Ultron** e **Minerva**). |
| [`heimdall-sdk-python/`](./heimdall-sdk-python/README.md) | Python (`auronforge-heimdall`) | SDK *plug and play* MCP-First para FastAPI/FastMCP/HTTP (plugado em **Jarvis** e **Alexandria**). |
| [`heimdall-e2e/`](./heimdall-e2e/README.md) | Vitest + Pytest | Suíte caixa-preta ponta a ponta contra Zitadel + Caddy + PostgreSQL reais (10 testes TS + Python). |
| [`brand/`](./brand/) | SVGs + Tailwind v4 Tokens | Kit oficial de marca alinhado ao AuronForge AI Hub (`#101419`, `#00A6E2`, `#71D1F6`, `#FFC400`). |
| [`docs/`](./docs/) | Markdown | Desenho de Solução, Arquitetura, Contratos, Brand Book, [Guia de Execução Local](./docs/guia-execucao-local.md), [Guia Plug & Play de Integração](./docs/guia-integracao-plug-and-play.md) e [Guia de Deploy em Produção (Self-Hosted)](./docs/guia-deploy-producao.md). |

---

## Subida Local Rápida (Ambiente Completo)

1. **Infraestrutura Core + Mailpit:**
   ```bash
   cd heimdall-infra
   docker compose up -d --wait
   node zitadel/bootstrap.mjs
   ```
2. **Observabilidade (opcional — Prometheus, Grafana, Loki, Promtail):**
   ```bash
   docker compose --profile observability up -d
   ```
3. **API & Portal Web:**
   ```bash
   cd ../heimdall-api && npm run migrate && npm run dev
   cd ../heimdall-web && npm run dev
   ```

### URLs Locais
- **Heimdall Web:** `http://localhost:4306`
- **Zitadel Console:** `http://localhost:8080/ui/console`
- **Heimdall API Swagger:** `http://localhost:8080/v1/docs`
- **Métricas Prometheus:** `http://localhost:8080/v1/metrics`
- **Mailpit (E-mails dev):** `http://localhost:8025`
- **Grafana (Dashboards + Loki Logs):** `http://localhost:3001` (`admin` / `heimdall-grafana`)
- **Prometheus:** `http://localhost:9090`

---

## GitFlow & CI/CD
Todos os 6 repositórios seguem **GitFlow** (`main`, `develop`, `release/*`, `feature/*`, `hotfix/*`) com workflows `.github/workflows/ci.yml` e `.github/workflows/cd.yml`.
