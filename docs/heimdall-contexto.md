# Heimdall by AuronForge — Contexto Consolidado do Projeto (Pré-v1.0.0)

> **Repositório oficial:** `https://github.com/AuronForge/Heimdall.git` (`main` com README | `develop` com toda a plataforma)  
> **Portal Web Local:** `http://localhost:4306` | **Gateway/Zitadel:** `http://localhost:8080` | **Status:** Pré-release (`v0.9.x`, aguardando corte da `v1.0.0`)

---

## 1. Visão & Dor Resolvida
O **Heimdall** é o **Identity Provider (IdP)** e **Authorization Control Plane** centralizado do **AuronForge AI Hub**, provendo autenticação unificada (SSO), autorização multi-tenant e proteção **MCP-First** para os 5 módulos do ecossistema: **Ultron**, **Minerva**, **Jarvis**, **Pandora** e **Alexandria**.

### Decisões Arquiteturais Principais (ADRs)
- **Motor OIDC / OAuth 2.1:** **Zitadel** (Apache 2.0, Go + PostgreSQL) — multi-tenancy nativo, auditoria event-sourced, M2M com JWT Profile e suporte nativo a **RFC 8693 Token Exchange** para comunicação bidirecional em malha entre os 5 módulos.
- **Estilo do Control Plane (`heimdall-api`):** **Monolito Modular + Arquitetura Hexagonal (Ports & Adapters)** em **TypeScript + Node.js + Fastify**, blindando o domínio contra lock-in no Zitadel (`IdentityProviderPort`), no motor de políticas (`PolicyEnginePort` — Postgres hoje, pronto para OpenFGA) e no cache (`CachePort`).
- **Modelo Multi-Tenant Híbrido:** 1 identidade única (`sub`), com **Workspace Pessoal** + N **Workspaces Empresariais** isolados estritamente por `org_id` em tokens, PATs, políticas e auditoria.
- **Autorização em 2 Camadas:**
  - **Camada 1 (JWT stateless via JWKS):** identidade (`sub`), workspace ativo (`org_id`), entitlements de módulos (`module:*`) e papéis base.
  - **Camada 2 (PDP `POST /v1/authz/check`):** permissões finas por recurso/projeto (ex.: *"publicar apenas no Projeto X da Minerva"*), com revogação imediata.
- **MCP-First Dual:** clientes MCP remotos via **OAuth 2.1 + PKCE + RFC 9728** (`/.well-known/oauth-protected-resource`) e clientes MCP locais/headless via **Scoped PATs (`hmd_live_*`)** amarrados a 1 `org_id`, módulos e filtro opcional de projetos.

---

## 2. Governança B2B, Conta & Segurança
- **Auto-cadastro bloqueado (`allowRegister=false`):** o Heimdall é interno/fechado; ninguém se auto-cadastra.
- **Controle Transacional de Assentos (`max_seats`):** lock de linha (`SELECT ... FOR UPDATE`) no PostgreSQL por `(org_id, module_id)` impedindo ultrapassar o limite contratado (`403 seat_limit_reached`), com **sync automático `Assento ↔ Role` (`module:<id>`) no Zitadel**.
- **Solicitações de Acesso (`Access Requests`):** fila `pending → approved / rejected` para empresas solicitarem novos usuários, upgrades de assentos, novos módulos ou permissões de projeto — com **execução automática** no backend ao aprovar como `platform:super_admin`.
- **Alterações Cadastrais & Troca de Senha:** módulo `account` (`GET/PUT /v1/account/me`, `POST /v1/account/me/password` com política de força, `POST /v1/account/users/:userId/password-reset`) integrado à Zitadel User v2 API e à aba **Minha Conta & Segurança** no `heimdall-web`.
- **E-mail Transacional (SMTP):** **Mailpit** local (`http://localhost:8025`) ativo no Zitadel e template pronto para **Resend** (`smtp.resend.com:587`) em produção.

---

## 3. Resiliência & Observabilidade Full-Stack
- **`CircuitBreaker`** com timeout (`5s`) e retry protegendo chamadas ao Zitadel (`503 circuit_open`).
- **`ResilientCacheAdapter` (Fail-Open):** `RedisCacheAdapter` (`ioredis` com invalidação por `SCAN`) com fallback transparente para `InMemoryLruCacheAdapter`.
- **Rate Limiting:** `@fastify/rate-limit` com respostas padronizadas RFC 9457 (`429 rate_limit_exceeded`).
- **Logs Estruturados (Pino):** JSON com `x-request-id` e redação automática (`[REDACTED]`) de tokens/senhas.
- **Stack `--profile observability`:** **Prometheus** (`:9090`, 4 alertas de SLA/segurança), **Grafana** (`:3001`, dashboard *Heimdall — Identity, AuthZ & Governance Overview* pré-provisionado) e **Loki + Promtail** (`:3100`, agregação de logs dos containers `heimdall-*`).
- **Métricas de Domínio (`/v1/metrics`):** latência HTTP histograma, `heimdall_authz_decisions_total`, `heimdall_authz_cache_total`, `heimdall_pat_introspections_total`, `heimdall_seat_limit_blocks_total` e `heimdall_circuit_breaker_state`.

---

## 4. Componentes, Integrações & Qualidade

| Módulo / Projeto | Stack | Status |
| :--- | :--- | :--- |
| **`heimdall-infra`** | Docker Compose, Zitadel, Postgres 16, Redis 7, Caddy (`Caddyfile.prod` TLS), Mailpit, Prometheus, Grafana, Loki/Promtail, scripts de backup | ✅ Rodando & validado |
| **`heimdall-api`** | TypeScript + Fastify + Postgres (`001` + `002` migrations) + Redis | ✅ **12/12 testes** + build OK |
| **`heimdall-web`** | React 19 + Vite (`:4306`) + OIDC PKCE (`/callback`) + 8 abas + Branding AuronForge | ✅ **2/2 testes** + build OK |
| **`heimdall-sdk-ts`** | `@auronforge/heimdall` (JWKS, PAT, AuthZ, RFC 8693, RFC 9728, Fastify) | ✅ **3/3 testes** + plugado em **Ultron** e **Minerva** |
| **`heimdall-sdk-python`** | `auronforge-heimdall` (httpx, PyJWT, FastAPI, FastMCP, RFC 8693, RFC 9728) | ✅ **7/7 testes** + plugado em **Jarvis** e **Alexandria** |
| **`heimdall-e2e`** | Vitest + Pytest contra Zitadel + Caddy + PostgreSQL reais | ✅ **8/8 E2E TS** + **2/2 E2E Python** |
| **`brand/`** | SVGs vetoriais *Bifrost Sentinel Shield* + tokens Tailwind v4 (`#101419`, `#00A6E2`, `#71D1F6`, `#FFC400`) | ✅ Aplicado no Web e no Zitadel |

---

## 5. URLs Locais & Próximos Passos até `v1.0.0`
- **Heimdall Web:** `http://localhost:4306`
- **Zitadel Console:** `http://localhost:8080/ui/console`
- **Heimdall API Swagger / Métricas:** `http://localhost:8080/v1/docs` • `http://localhost:8080/v1/metrics`
- **Mailpit:** `http://localhost:8025` | **Grafana:** `http://localhost:3001` | **Prometheus:** `http://localhost:9090`

### Pendências para o corte `v1.0.0` e `v1.1.0+`
1. Plugar o SDK na **Pandora** quando o repositório entrar no workspace *(já provisionada no Zitadel com `sa-pandora` e `module:pandora`)*.
2. Realizar merge de `develop` → `release/1.0.0` → `main` e criar a tag `v1.0.0` quando aprovado.
3. Backlog `v1.1.0+`: Webhook de Billing (Stripe/Asaas), SSO Corporativo guiado (Entra ID/Google/SAML) e `NotificationPort` de negócio para e-mails de aprovação.
