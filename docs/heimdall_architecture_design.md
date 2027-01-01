# Desenho de Arquitetura — Heimdall (AuronForge)

> [!NOTE]
> Este documento define **como** o Heimdall será estruturado internamente, avaliando os estilos arquiteturais possíveis e detalhando a arquitetura recomendada em **TypeScript (Node.js + Fastify)** + **Zitadel** + **SDKs (TS & Python MCP-First)**.

---

## 1. Escolha do Estilo Arquitetural (Trade-offs)

Para o serviço próprio do Heimdall (`heimdall-api` — que cuida de Control Plane, Permissões por Recurso, Scoped PATs e Onboarding no Zitadel), avaliamos 3 estilos:

| Estilo Arquitetural | Prós para o Heimdall | Contras / Riscos | Veredito |
| :--- | :--- | :--- | :--- |
| **Microserviços** *(separar AuthZ, PATs, Onboarding e Tenants em serviços distintos)* | Escala independente por domínio; times grandes trabalham em paralelo. | **Over-engineering agora:** adiciona saltos extras de rede no caminho crítico de autenticação, transações distribuídas, 4x mais pipelines/deploy e debug complexo para equipe enxuta. | **Não recomendado nesta fase.** |
| **Monolito Tradicional em Camadas (MVC/CRUD)** | Rápido no dia 1. | Alto acoplamento direto com a API do Zitadel e com o banco; difícil trocar o motor de AuthZ (Postgres → OpenFGA) ou extrair um serviço no futuro. | **Arriscado para sustentabilidade.** |
| **Monolito Modular + Arquitetura Hexagonal (Ports & Adapters)** | **Melhor equilíbrio:** 1 único deploy Fastify ultra-rápido, fronteiras rígidas entre módulos internos, **zero lock-in** no Zitadel ou no motor de AuthZ (tudo atrás de *Ports*), testabilidade altíssima e caminho limpo para extrair o módulo de AuthZ para um microserviço no futuro se a escala pedir. | Exige disciplina inicial na definição de *Ports*, *Adapters* e limites entre módulos internos. | **Recomendado.** |

> [!TIP]
> **Por que Monolito Modular + Hexagonal brilha no Heimdall:**
> Na prática, o sistema inteiro terá apenas **2 processos de runtime** (+ bancos): o **Zitadel** (engine OIDC/OAuth2 isolada) e o **Heimdall API** (Monolito Modular Hexagonal em Fastify/TS). Você ganha a simplicidade operacional de 1 serviço próprio com o desacoplamento arquitetural de sistemas enterprise.

---

## 2. Arquitetura de Containers (Visão de Deploy)

```mermaid
flowchart TD
    subgraph External["Clientes & Módulos do Hub"]
        WEB["Hub UI / Web Apps (TS)"]
        MCP_PY["Módulos MCP & IA (Python / FastMCP / FastAPI)"]
        SVC_TS["Serviços & CLIs (TS / Node / Fastify)"]
    end

    subgraph HeimdallPlatform["Plataforma Heimdall"]
        GW["Reverse Proxy / TLS (auth.auronforge.ai)"]
        UI["Heimdall Web (Portal & Login UI - Repo Próprio)"]
        ZIT["Zitadel (IdP Core - Go)"]
        API["Heimdall API (Monolito Modular Hexagonal - TS/Fastify)"]
        REDIS[("Redis (Cache curto: PATs, AuthZ, Rate Limit)")]
        PG_H[("PostgreSQL - Heimdall (Policies, PATs, Tenants Meta)")]
        PG_Z[("PostgreSQL - Zitadel (Identities, Grants, Audit)")]
    end

    WEB --> GW
    MCP_PY --> GW
    SVC_TS --> GW

    GW -->|"/app, /portal, /login"| UI
    GW -->|"/oauth, /oidc"| ZIT
    GW -->|"/v1/authz, /v1/pats, /v1/workspaces"| API

    UI -->|"OIDC + API Calls"| GW
    API -->|"Management API (via IdentityPort)"| ZIT
    API --> PG_H
    API --> REDIS
    ZIT --> PG_Z
```

*(Nota: no MVP inicial, o Redis é opcional — o `CachePort` pode começar com um `InMemoryLruCacheAdapter` e trocar para `RedisCacheAdapter` quando houver múltiplas réplicas do `heimdall-api`.)*

---

## 3. Arquitetura Interna Hexagonal (`heimdall-api`)

O `heimdall-api` é dividido em **4 Módulos de Domínio** bem isolados, onde o núcleo de negócio (**Domain + Application**) nunca importa Fastify, Prisma/Drizzle, Zitadel SDK ou Redis diretamente — apenas **Ports** (interfaces):

```mermaid
flowchart LR
    subgraph Inbound["Driving Adapters (Entrada)"]
        HTTP["Fastify HTTP Routes (/v1/authz, /v1/pats, /v1/workspaces)"]
        CLI_AD["Heimdall CLI (Admin / Provisioning)"]
    end

    subgraph Core["Núcleo Hexagonal (Domínios Modulares)"]
        M_WS["Módulo: Workspaces & Entitlements"]
        M_AZ["Módulo: Resource AuthZ (PDP)"]
        M_PAT["Módulo: Scoped PATs / API Keys"]
        M_AUD["Módulo: Audit & Events"]
    end

    subgraph Outbound["Driven Adapters (Saída via Ports)"]
        P_ID["ZitadelIdentityAdapter (IdentityProviderPort)"]
        P_POL["PostgresPolicyAdapter (PolicyEnginePort - futuro OpenFGA)"]
        P_DB["PostgresRepoAdapter (RepositoryPort)"]
        P_CA["Lru / RedisCacheAdapter (CachePort)"]
    end

    HTTP --> M_WS
    HTTP --> M_AZ
    HTTP --> M_PAT
    CLI_AD --> M_WS

    M_WS --> P_ID
    M_WS --> P_DB
    M_AZ --> P_POL
    M_AZ --> P_CA
    M_PAT --> P_DB
    M_PAT --> P_CA
    M_WS --> M_AUD
    M_AZ --> M_AUD
    M_PAT --> M_AUD
```

### Detalhamento dos 4 Módulos Internos

1. **`workspaces` (Tenancy & Entitlements)**
   - Orquestra o ciclo de vida do **Workspace Pessoal** e dos **Workspaces Empresariais** no Zitadel via `IdentityProviderPort`.
   - Controla quais dos 5 módulos estão contratados/ativos por Workspace (atualizando os *Project Grants* no Zitadel).
   - Gerencia convites de usuários para empresas parceiras.
2. **`authz` (Policy Decision Point — Camada 2)**
   - Implementa `PolicyEnginePort` com métodos `check(subject, org, resource, action)`, `grant(...)` e `revoke(...)`.
   - **Adapter MVP:** `PostgresPolicyAdapter` (tabelas `resource_grants` e `resource_roles` indexadas por `(org_id, user_id, module, resource_type, resource_id)`).
   - **Caminho de evolução:** se no futuro surgirem hierarquias profundas (Organização → Departamento → Time → Projeto → Pasta → Artefato), basta plugar `OpenFgaPolicyAdapter` sem mudar nenhuma rota HTTP nem nenhum dos 5 módulos.
3. **`pats` (Scoped Personal Access Tokens para MCP Local & CLI)**
   - Emite tokens com formato identificável (ex.: `hmd_live_<prefix>_<secret>`), armazenando **apenas o hash criptográfico (SHA-256 / Argon2)** no banco.
   - Todo PAT é obrigatoriamente vinculado a `1 user_id + 1 org_id + lista de módulos/escopos + expiração`.
   - Expõe `POST /v1/pats/introspect` para os módulos MCP validarem o PAT e receberem o mesmo objeto de contexto de um JWT (`user_id`, `org_id`, `modules`, `scopes`).
4. **`audit` (Trilha de Auditoria de Autorização)**
   - Registra criação/revogação de PATs, concessão de acesso a projetos, ativação de módulos em parceiros e falhas críticas de autorização (complementando a auditoria de login já nativa do Zitadel).

---

## 4. Estratégia de SDKs "Plug & Play" (TS + Python MCP-First)

Para que o ecossistema seja consistente nas duas linguagens escolhidas:

| Pacote | Linguagem / Framework Alvo | O que entrega pronto ("Plug & Play") |
| :--- | :--- | :--- |
| **`@auronforge/heimdall`** | TypeScript (Node.js, Fastify, Next.js, CLIs) | Plugin Fastify de auth (JWT via JWKS + fallback automático para PAT `hmd_*`), guard de módulo (`requireModule`), helper `assertCan` (Camada 2), cliente de **Token Exchange (RFC 8693)** e cliente M2M. |
| **`auronforge-heimdall`** | Python (FastMCP, FastAPI, Starlette, agentes IA/RAG) | Middleware/Dependency para FastAPI e **FastMCP**, endpoint automático `/.well-known/oauth-protected-resource` (compatível com MCP OAuth 2.1), validação unificada JWT + PAT, `assert_can` assíncrono (`httpx`) e helper de **Token Exchange** para chamar outros módulos. |
| **`heimdall-cli`** | TypeScript (Node.js) | CLI para devs e operação: `heimdall login`, `heimdall switch-org`, `heimdall pat create --org empresa-a --module minerva`, e scripts de bootstrap/provisionamento do Zitadel. |

---

## 5. Separação de Repositórios e Ciclos de Vida

Para garantir deploy independente, governança clara e isolamento entre código de aplicação, infraestrutura, interface e validação ponta a ponta, a solução do Heimdall é organizada em **repositórios separados**:

| Repositório | Stack Principal | Responsabilidade |
| :--- | :--- | :--- |
| **`heimdall-infra`** | Docker Compose / IaC (Terraform/Helm) + Scripts de Bootstrap | Provisionamento e operação da stack completa (Zitadel, Postgres, Redis, Reverse Proxy/TLS), variáveis de ambiente por estágio (`local`, `staging`, `prod`) e bootstrap declarativo dos 5 módulos no Zitadel. |
| **`heimdall-api`** | TypeScript + Node.js + Fastify | Monolito Modular Hexagonal (`workspaces`, `authz`, `pats`, `audit`) + contrato OpenAPI/Swagger + `heimdall-cli` (ou repo próprio para CLI/SDKs). |
| **`heimdall-web`** | TypeScript (Next.js / React) | Portal do Heimdall: Login UI customizada (Zitadel Login v2), seletor e gestão de Workspaces (Pessoal ↔ Empresas), convites, gestão de módulos contratados, criação/revogação de Scoped PATs e gestão de permissões por projeto. |
| **`heimdall-sdk-ts`** | TypeScript (Node.js / Fastify / Next.js) | Pacote `@auronforge/heimdall` com SemVer próprio, CI/CD independente e instalação via npm/registry ou Git tag. |
| **`heimdall-sdk-python`** | Python (FastMCP / FastAPI / Starlette) | Pacote `auronforge-heimdall` com SemVer próprio, foco MCP-First (`/.well-known/oauth-protected-resource`, JWT + PAT, Token Exchange) e instalação via PyPI/registry ou Git tag. |
| **`heimdall-e2e`** | Playwright / TypeScript + Pytest (MCP Client) | Suíte dedicada de testes ponta a ponta que sobe um ambiente efêmero (consumindo `heimdall-infra`) e valida as 6 jornadas reais: SSO, isolamento Pessoal vs. Empresa A, bloqueio de módulo não contratado, permissão por Projeto X, MCP OAuth 2.1 + Scoped PAT e malha bidirecional com Token Exchange. |

### Estrutura interna do `heimdall-api` (Hexagonal)

```text
heimdall-api/
├── src/
│   ├── modules/
│   │   ├── workspaces/     # domain/ application/ ports/ adapters/
│   │   ├── authz/          # domain/ application/ ports/ adapters/
│   │   ├── pats/           # domain/ application/ ports/ adapters/
│   │   └── audit/          # domain/ application/ ports/ adapters/
│   ├── shared/             # erros, logger, config, crypto
│   └── http/               # Fastify server, plugins, OpenAPI/Swagger
├── tests/
│   ├── unit/               # Domínio e use-cases com mocks de Ports
│   └── integration/        # Adapters reais (Postgres, Zitadel)
└── package.json
```

---

## 6. ADRs (Decisões Arquiteturais para Validação)

| ADR | Decisão | Justificativa Principal |
| :--- | :--- | :--- |
| **ADR-001** | **Zitadel (Apache 2.0)** como motor OIDC/OAuth 2.1 | Multi-tenant nativo, leve (Go), auditoria imutável e suporte nativo a RFC 8693 (Token Exchange) para a malha bidirecional. |
| **ADR-002** | **Monolito Modular + Hexagonal** para o `heimdall-api` | Evita overhead de microserviços no estágio atual, mas isola Zitadel e motor de políticas atrás de *Ports* (zero lock-in, fácil extração futura). |
| **ADR-003** | **Fastify + TypeScript** no `heimdall-api` e CLI; **SDK Python** dedicado para MCP/IA | Alinha cada tecnologia onde ela performa melhor no Hub AuronForge. |
| **ADR-004** | **Suporte Dual MCP-First (OAuth 2.1 + Scoped PATs)** | Cobre tanto clientes MCP remotos interativos (padrão oficial MCP) quanto clientes MCP locais/headless/CLI sem perder isolamento por `org_id`. |
| **ADR-005** | **Autorização em 2 Camadas (JWT + PDP com `PolicyEnginePort`)** | Mantém JWT leve e rápido (~0ms) para módulos/papéis e permite revogação imediata e controle fino por projeto/recurso na Camada 2. |
| **ADR-006** | **Separação de Repositórios (Infra, API, Web, SDK TS, SDK Python, E2E)** | Ciclos de release e SemVer 100% independentes por tecnologia, governança de infra isolada, e consumo direto dos SDKs via registry ou Git tag. A paridade entre `heimdall-sdk-ts` e `heimdall-sdk-python` é garantida pelo contrato OpenAPI do `heimdall-api` e validada pelo `heimdall-e2e`. |
