# Roadmap de MVPs — Heimdall (`v0.1.0` → `v1.0.0`)

Este plano organiza a construção do **Heimdall** em **4 marcos incrementais**, onde cada versão entrega valor testável de ponta a ponta sem esperar o ecossistema inteiro ficar pronto.

---

## 1. Status Atual (O que já existe vs. Pendente)

| Repositório / Entregável | Status | Próxima Ação |
| :--- | :---: | :--- |
| **Desenho de Solução, Arquitetura & Contratos** | ✅ Concluído | Usar como especificação viva. |
| **`heimdall-infra`** | 🟡 Estrutura pronta (`--dry-run` OK) | Renomear os 3 módulos placeholders + subir Docker + rodar bootstrap real no Zitadel. |
| **`heimdall-api`** *(TS + Fastify Hexagonal)* | ⬜ Pendente | Criar projeto, migrations Postgres, 4 módulos hexagonais e OpenAPI. |
| **`heimdall-sdk-ts`** *(`@auronforge/heimdall`)* | ⬜ Pendente | Criar SDK TS (JWKS, PAT, `assertCan`, Token Exchange). |
| **`heimdall-sdk-python`** *(`auronforge-heimdall`)* | ⬜ Pendente | Criar SDK Python MCP-First (FastMCP/FastAPI, RFC 9728, JWT+PAT, Token Exchange). |
| **`heimdall-web`** *(Portal & Login UI)* | ⬜ Pendente | Criar portal de Workspaces, Convites, PATs e Permissões por Projeto. |
| **`heimdall-e2e`** *(Playwright + Pytest MCP)* | ⬜ Pendente | Criar suíte caixa-preta validando as 6 jornadas contra ambiente efêmero. |

---

## 2. Marcos de Entrega até a `v1.0.0`

### `v0.1.0` — MVP Fundação: Identidade + AuthZ API + Scoped PATs
**Objetivo:** Ter o núcleo do Heimdall rodando localmente, emitindo tokens multi-tenant pelo Zitadel e respondendo decisões de autorização por recurso e introspecção de PATs.

- **`heimdall-infra`**:
  - Atualizar `modules.config.json` com os nomes reais dos 5 módulos.
  - Subir stack (`docker compose up -d`) e executar `bootstrap.mjs` real contra o Zitadel.
- **`heimdall-api`** (Monolito Modular Hexagonal em TS + Fastify):
  - Setup Fastify + Swagger/OpenAPI + Zod/TypeBox + migrations PostgreSQL (DDL do `heimdall_contracts.md`).
  - Módulo `workspaces` + `ZitadelIdentityAdapter` (`IdentityProviderPort`).
  - Módulo `authz` + `PostgresPolicyAdapter` (`POST /v1/authz/check`, `/check-batch`, `/grants`).
  - Módulo `pats` (`POST /v1/pats`, `/introspect`, `DELETE /v1/pats/{id}`).
  - Módulo `audit` + `InMemoryLruCacheAdapter` (`CachePort`).
  - Testes unitários (domínio com mocks de Ports) e testes de integração (Postgres real).

> **Critério de Pronto (`v0.1.0`):** Zitadel autentica usuário no workspace `AuronForge`, emite JWT com `org_id` + `module:*`, e o `heimdall-api` responde `/v1/authz/check` (< 15ms) e `/v1/pats/introspect`.

---

### `v0.2.0` — MVP Plug & Play MCP-First + Piloto Bidirecional (Ultron ↔ Minerva)
**Objetivo:** Provar na prática que plugar módulos TS e Python/MCP é simples e que a malha bidirecional funciona com isolamento total.

- **`heimdall-sdk-ts`** (`v0.1.0`):
  - Validação JWKS local + fallback automático para PAT (`hmd_*`), middleware Fastify, `requireModule`, `assertCan`, cliente M2M e `exchangeToken` (RFC 8693).
- **`heimdall-sdk-python`** (`v0.1.0`):
  - Middleware/Dependencies para FastAPI e **FastMCP**, endpoint automático `/.well-known/oauth-protected-resource` (MCP OAuth 2.1), validação unificada JWT + PAT, `assert_can` e `exchange_token`.
- **Piloto Real (2 módulos):**
  - Integrar **Ultron** e **Minerva** com os SDKs.
  - Validar em cenário real:
    1. Bloqueio de acesso quando o workspace não possui `module:minerva`.
    2. Permissão fina: publicar no `Projeto X` (permitido) vs. `Projeto Z` (negado).
    3. Chamada bidirecional Ultron ↔ Minerva em nome do usuário preservando `org_id` e `act`.
    4. Consumo de tool MCP via **Scoped PAT** e via **OAuth 2.1**.

> **Critério de Pronto (`v0.2.0`):** Ultron e Minerva protegidos ponta a ponta pelo Heimdall, conversando bidirecionalmente com auditoria de `sub`, `org_id` e `act`.

---

### `v0.3.0` — MVP Portal Self-Service (`heimdall-web`) + Rollout dos 5 Módulos
**Objetivo:** Dar autonomia para a equipe AuronForge e convidados gerenciarem seus acessos, alternarem entre Workspace Pessoal e Empresarial e operarem todos os 5 módulos.

- **`heimdall-web`** (Next.js / React):
  - Branding AuronForge / Heimdall na experiência de login.
  - Fluxo automático de **Workspace Pessoal** + **Seletor de Workspace** (Pessoal ↔ AuronForge ↔ Empresa A) com troca limpa de token.
  - Gestão de membros e convites por e-mail.
  - Tela de geração e revogação instantânea de **Scoped PATs** (para uso em MCP local/CLI).
  - Tela de gestão de **Permissões por Projeto/Recurso** e visualização de módulos ativos.
- **Rollout no Hub:**
  - Plugar os outros 3 módulos do Hub usando `heimdall-sdk-ts` e `heimdall-sdk-python`.

> **Critério de Pronto (`v0.3.0`):** Todos os 5 módulos operando em uso interno real pela AuronForge e colegas convidados, sem misturar conta pessoal e conta corporativa.

---

### `v1.0.0` — Prontidão Enterprise & MVP em Parceiro B2B (`heimdall-e2e` + Hardening)
**Objetivo:** Garantir confiabilidade, segurança e automação de testes para rodar o primeiro MVP dentro de uma empresa parceira.

- **`heimdall-e2e`**:
  - Suíte automatizada (Playwright + Pytest MCP Client) rodando em CI contra a `heimdall-infra` efêmera, cobrindo todas as **6 jornadas** do `heimdall_solution_design.md`.
- **Hardening de Produção (`heimdall-infra` + `heimdall-api`)**:
  - TLS real com domínio (`auth.auronforge.ai`), ativação do `RedisCacheAdapter`, rate limiting, rotação de chaves e rotina de backup PostgreSQL.
  - Guia/template pronto para habilitar **SSO Corporativo** (Google Workspace / Microsoft Entra ID / SAML) na Organization de um cliente parceiro.
  - Release `v1.0.0` taggeada nos 6 repositórios com documentação de operação e onboarding de parceiros.

> **Critério de Pronto (`v1.0.0`):** 100% das 6 jornadas verdes no `heimdall-e2e`, SLA de latência validado e checklist de segurança B2B cumprido para entrada no primeiro parceiro.

---

## 3. Evoluções de Segurança & Pós-`v1.0.0` (Backlog Priorizado)

| Item | Status Atual | Evolução Planejada |
| :--- | :--- | :--- |
| **Troca e Recuperação de Senha** | 🟡 **Nativo no Zitadel + SMTP (Mailpit/Resend)** *(reset via e-mail na tela de login e troca em `/ui/console/users/me`)* | Adicionar aba **"Minha Conta & Segurança"** no `heimdall-web` para troca de senha in-app (`Zitadel User v2 API`), botão **"Forçar redefinição de senha"** por admin/owner no painel de equipe, e gestão de MFA/Passkeys. |
| **Integração Pandora** | 🟡 Provisionada no Zitadel (`sa-pandora`, `module:pandora`) | Plugar SDK do Heimdall quando o repositório da Pandora entrar no workspace. |
| **Notificações de Negócio (`NotificationPort`)** | ⬜ Backlog | Enviar e-mail (Mailpit/Resend) ao `org:owner` quando uma `Access Request` for aprovada ou rejeitada. |
| **Webhook de Billing (Stripe / Asaas)** | ⬜ Backlog | Liberar módulos e `max_seats` automaticamente ao confirmar pagamento ou suspender em inadimplência. |
| **SSO Corporativo Guiado (Entra ID / Google / SAML)** | ⬜ Backlog | Tela exclusiva `platform:super_admin` no `heimdall-web` para configurar IdP próprio de clientes B2B. |
